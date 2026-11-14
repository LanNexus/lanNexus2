import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api/axios';
import type { AgentLog, PaginatedAgentLogs } from '../src/api/agents';
import { useAgentsStore } from '../src/stores/agents';
import { wsService } from '../src/services/websocket';

class TestSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static latest: TestSocket;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { TestSocket.latest = this; }
  open() { this.readyState = 1; this.onopen?.(); }
  close() { this.readyState = 3; this.onclose?.(); }
  log(entry: AgentLog) { this.onmessage?.({ data: JSON.stringify({ type: 'agent:log', payload: entry }) }); }
}

function log(id: number, level: AgentLog['level'] = 'info', agentId = 1): AgentLog {
  return { id, agentId, level, message: `line ${id}\n  output <script>`,
    timestamp: new Date(id * 1000).toISOString(), createdAt: new Date(id * 1000).toISOString() };
}
function page(items: AgentLog[], total = items.length, currentPage = 1, perPage = 2,
  snapshotWatermark = Math.max(0, ...items.map((entry) => entry.id))): PaginatedAgentLogs {
  return { items, meta: { page: currentPage, perPage, total, totalPages: Math.ceil(total / perPage) },
    snapshotWatermark };
}
function deferred() {
  let resolve!: (value: PaginatedAgentLogs) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<PaginatedAgentLogs>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const originalAdapter = api.defaults.adapter;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
let pinia: ReturnType<typeof createPinia>;
let respond: (config: InternalAxiosRequestConfig) => unknown | Promise<unknown>;
let requests: InternalAxiosRequestConfig[];

beforeEach(() => {
  Object.defineProperty(globalThis, 'window', { configurable: true,
    value: { location: { protocol: 'https:', host: 'lan.example' } } });
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: TestSocket });
  pinia = createPinia();
  setActivePinia(pinia);
  requests = [];
  respond = () => page([]);
  const adapter: AxiosAdapter = async (config) => {
    requests.push(config);
    return { data: await respond(config), status: 200, statusText: 'OK', headers: {}, config };
  };
  api.defaults.adapter = adapter;
  wsService.connect();
  TestSocket.latest.open();
  useAgentsStore().subscribeToAgentEvents();
});

afterEach(() => {
  disposePinia(pinia);
  wsService.disconnect();
  api.defaults.adapter = originalAdapter;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalSocket) Object.defineProperty(globalThis, 'WebSocket', originalSocket);
  else Reflect.deleteProperty(globalThis, 'WebSocket');
});

test('live logs respect agent and exact level, stay sorted and bounded to the selected page size', async () => {
  const store = useAgentsStore();
  respond = () => page([log(3, 'error'), log(2, 'error')]);
  await store.fetchLogs(1, { level: 'error', perPage: 2 });
  TestSocket.latest.log(log(9));
  TestSocket.latest.log(log(10, 'error', 2));
  TestSocket.latest.log(log(4, 'error'));
  TestSocket.latest.log(log(4, 'error'));
  TestSocket.latest.log(log(1, 'error'));
  expect(store.logs.map((entry) => entry.id)).toEqual([4, 3]);
  expect(store.logsMeta.total).toBe(4);
});

test('live events do not insert into historical pages', async () => {
  const store = useAgentsStore();
  respond = () => page([log(2), log(1)], 4, 2);
  await store.fetchLogs(1, { page: 2, perPage: 2 });
  TestSocket.latest.log(log(5));
  expect(store.logs.map((entry) => entry.id)).toEqual([2, 1]);
  expect(store.logsMeta).toEqual({ page: 2, perPage: 2, total: 5, totalPages: 3 });
});

test.each([false, true])('first-page fetch merges live events without duplicates (snapshot includes event: %s)', async (included) => {
  const store = useAgentsStore();
  const pending = deferred();
  respond = () => pending.promise;
  const fetch = store.fetchLogs(1, { perPage: 2 });
  TestSocket.latest.log(log(3));
  pending.resolve(included ? page([log(3), log(2)], 3) : page([log(2), log(1)], 2));
  await fetch;
  expect(store.logs.map((entry) => entry.id)).toEqual([3, 2]);
  expect(store.logsMeta.total).toBe(3);
});

test('older responses and failures cannot overwrite newer filters or loading state', async () => {
  const store = useAgentsStore();
  const old = deferred();
  const latest = deferred();
  respond = () => old.promise;
  const first = store.fetchLogs(1);
  respond = () => latest.promise;
  const second = store.fetchLogs(2, { level: 'error', perPage: 2 });
  old.reject(new Error('old request failed'));
  await first;
  expect(store.logsLoading).toBe(true);
  latest.resolve(page([log(4, 'error', 2)]));
  await second;
  expect(store.logs.map((entry) => entry.id)).toEqual([4]);
  expect(store.logsAgentId).toBe(2);
  expect(store.logsLevel).toBe('error');
});

test('clearLogs invalidates pending responses', async () => {
  const store = useAgentsStore();
  const pending = deferred();
  respond = () => pending.promise;
  const fetch = store.fetchLogs(1);
  store.clearLogs();
  pending.resolve(page([log(1)]));
  await fetch;
  expect(store.logs).toEqual([]);
  expect(store.logsAgentId).toBeNull();
  expect(store.logsLoading).toBe(false);
});

test('a successful stale page response cannot replace the latest selection', async () => {
  const store = useAgentsStore();
  const pending = deferred();
  respond = () => pending.promise;
  const old = store.fetchLogs(1, { page: 2 });
  respond = () => page([log(9, 'error')]);
  await store.fetchLogs(1, { page: 1, level: 'error', perPage: 2 });
  pending.resolve(page([log(1)], 4, 2));
  await old;
  expect(store.logs.map((entry) => entry.id)).toEqual([9]);
  expect(store.logsMeta.page).toBe(1);
  expect(store.logsLevel).toBe('error');
});

test('reconnect backfills the selected page and filter and disposal removes listeners', async () => {
  const store = useAgentsStore();
  respond = () => page([log(1, 'warn')], 3, 2);
  await store.fetchLogs(1, { page: 2, level: 'warn', perPage: 2 });
  wsService.disconnect();
  respond = () => page([log(2, 'warn')], 4, 2);
  wsService.connect();
  TestSocket.latest.open();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(requests.at(-1)?.params).toEqual({ page: 2, perPage: 2, level: 'warn' });
  expect(store.logs.map((entry) => entry.id)).toEqual([2]);
  store.$dispose();
  requests.length = 0;
  wsService.disconnect();
  wsService.connect();
  TestSocket.latest.open();
  expect(requests).toHaveLength(0);
});

test('manual creation uses the same filtering and event deduplication', async () => {
  const store = useAgentsStore();
  await store.fetchLogs(1, { level: 'error', perPage: 2 });
  respond = () => log(1);
  await store.addLog(1, { message: 'info' });
  expect(store.logs).toEqual([]);
  respond = () => { TestSocket.latest.log(log(2, 'error')); return log(2, 'error'); };
  await store.addLog(1, { level: 'error', message: 'error' });
  expect(store.logs.map((entry) => entry.id)).toEqual([2]);
  expect(store.logsMeta.total).toBe(1);
});

test('a backdated high-ID event already counted outside page one is not counted twice', async () => {
  const store = useAgentsStore();
  const pending = deferred();
  respond = () => pending.promise;
  const fetch = store.fetchLogs(1, { perPage: 2 });
  const backdated = { ...log(50), timestamp: new Date(0).toISOString() };
  TestSocket.latest.log(backdated);
  // The event is in the database snapshot but outside its timestamp-sorted page.
  pending.resolve(page([log(10), log(9)], 11, 1, 2, 50));
  await fetch;
  expect(store.logsMeta.total).toBe(11);
  expect(store.logs.map((entry) => entry.id)).toEqual([10, 9]);
});

test('historical reconnect counts a concurrent event after the new snapshot exactly once', async () => {
  const store = useAgentsStore();
  respond = () => page([log(2), log(1)], 100, 2, 2, 100);
  await store.fetchLogs(1, { page: 2, perPage: 2 });
  wsService.disconnect();
  const pending = deferred();
  respond = () => pending.promise;
  wsService.connect();
  TestSocket.latest.open();
  TestSocket.latest.log(log(111));
  pending.resolve(page([log(4), log(3)], 110, 2, 2, 110));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(store.logsMeta.total).toBe(111);
  expect(store.logsMeta.totalPages).toBe(56);
  expect(store.logs.map((entry) => entry.id)).toEqual([4, 3]);
});
