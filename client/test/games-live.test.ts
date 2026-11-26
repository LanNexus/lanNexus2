import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api/axios';
import type { Game, PaginatedGames } from '../src/api/games';
import { useGamesStore } from '../src/stores/games';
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

  constructor(readonly url: string) {
    TestSocket.latest = this;
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }

  sendEvent(type: string, payload: unknown) {
    this.onmessage?.({ data: JSON.stringify({ type, payload }) });
  }
}

function game(id: string, name = id): Game {
  return {
    id, name, steamGridDbId: null, steamAppId: null, rawgId: null, igdbId: null,
    description: null, icon: null, logo: null, headerImage: null,
    imageCard: null, heroImage: null, type: 'Game', platform: 'archive', status: 'Published',
    needsKey: false, executable: null, executables: [], archive: null,
    sourceRepoId: null, sourceGameId: null, gamedigType: null, queryPort: null,
    install: null, uninstall: null, play: null, stop: null, query: null,
    installBlockly: null, uninstallBlockly: null, playBlockly: null,
    stopBlockly: null, queryBlockly: null,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  };
}

function page(items: Game[], total = items.length, currentPage = 1, perPage = 20): PaginatedGames {
  return { items, meta: { page: currentPage, perPage, total, totalPages: Math.ceil(total / perPage) } };
}

const originalAdapter = api.defaults.adapter;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
let pinia: ReturnType<typeof createPinia>;
let requests: InternalAxiosRequestConfig[];
let respond: (config: InternalAxiosRequestConfig) => unknown | Promise<unknown>;

beforeEach(() => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { location: { protocol: 'https:', host: 'lan.example' } },
  });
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

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('created games refresh the filtered page instead of being blindly inserted', async () => {
  const store = useGamesStore();
  respond = () => page([game('existing')], 3, 2, 2);
  await store.fetchGames({ page: 2, perPage: 2, search: 'existing', type: 'Game', status: 'Published' });
  TestSocket.latest.sendEvent('game:created', game('non-matching'));
  await settle();
  expect(store.games.map((item) => item.id)).toEqual(['existing']);
  expect(store.meta.total).toBe(3);
  expect(requests.at(-1)?.params).toEqual({
    page: 2, perPage: 2, search: 'existing', type: 'Game', status: 'Published',
  });
});

test('updated games refresh list membership and update the open detail immediately', async () => {
  const store = useGamesStore();
  respond = (config) => config.url === '/games/one' ? game('one') : page([game('one')]);
  await store.fetchGames({ search: 'one' });
  await store.fetchGame('one');
  respond = () => page([]);
  TestSocket.latest.sendEvent('game:updated', game('one', 'renamed'));
  expect(store.current?.name).toBe('renamed');
  await settle();
  expect(store.games).toEqual([]);
  expect(store.meta.total).toBe(0);
});

test('HTTP and live updates retain storedType separately from archive compatibility type', async () => {
  const store = useGamesStore();
  const archived: Game = {
    ...game('one'), type: 'Custom', storedType: 'FPS', archive: '/uploads/games/archives/game.zip',
  };
  respond = (config) => config.url === '/games/one' ? archived : page([archived]);
  await store.fetchGames();
  await store.fetchGame('one');
  expect(store.current).toMatchObject({ type: 'Custom', storedType: 'FPS' });
  expect(store.games[0]).toMatchObject({ type: 'Custom', storedType: 'FPS' });

  const changed: Game = { ...archived, storedType: 'Legacy Arena' };
  respond = () => page([changed]);
  TestSocket.latest.sendEvent('game:updated', changed);
  expect(store.current).toMatchObject({ type: 'Custom', storedType: 'Legacy Arena' });
  await settle();
  expect(store.games[0]).toMatchObject({ type: 'Custom', storedType: 'Legacy Arena' });

  const removed: Game = { ...changed, type: 'Legacy Arena', archive: null };
  respond = () => page([removed]);
  TestSocket.latest.sendEvent('game:updated', removed);
  expect(store.current).toMatchObject({ type: 'Legacy Arena', storedType: 'Legacy Arena', archive: null });
  await settle();
  expect(store.games[0]).toEqual(removed);
});

test('deletion clears the detail and moves an emptied last page back', async () => {
  const store = useGamesStore();
  respond = (config) => config.url === '/games/three' ? game('three') : page([game('three')], 3, 2, 2);
  await store.fetchGames({ page: 2, perPage: 2 });
  await store.fetchGame('three');
  respond = (config) => config.params.page === 2
    ? page([], 2, 2, 2)
    : page([game('one'), game('two')], 2, 1, 2);
  TestSocket.latest.sendEvent('game:deleted', { id: 'three' });
  expect(store.current).toBeNull();
  await settle();
  expect(store.games.map((item) => item.id)).toEqual(['one', 'two']);
  expect(store.meta).toEqual({ page: 1, perPage: 2, total: 2, totalPages: 1 });
});

test.each([
  ['create', 'before'],
  ['create', 'after'],
  ['import', 'before'],
  ['import', 'after'],
])('local %s with its event arriving %s the response does not duplicate games', async (action, timing) => {
  const store = useGamesStore();
  respond = () => page([]);
  await store.fetchGames();
  const created = game('new');
  respond = (config) => {
    if (config.method === 'post') {
      if (timing === 'before') TestSocket.latest.sendEvent('game:created', created);
      return created;
    }
    return page([created]);
  };
  if (action === 'create') await store.createGame({ name: 'new' });
  else await store.importFromFinder({ rawgId: '1', sgdbId: '1' });
  if (timing === 'after') TestSocket.latest.sendEvent('game:created', created);
  await settle();
  expect(store.games.map((item) => item.id)).toEqual(['new']);
  expect(store.meta.total).toBe(1);
});

test('repeated delete events use server totals, including games outside the page', async () => {
  const store = useGamesStore();
  respond = () => page([game('one')], 5);
  await store.fetchGames();
  respond = () => page([game('one')], 4);
  TestSocket.latest.sendEvent('game:deleted', { id: 'other' });
  TestSocket.latest.sendEvent('game:deleted', { id: 'other' });
  await settle();
  expect(store.meta.total).toBe(4);
  expect(store.games.map((item) => item.id)).toEqual(['one']);
});

test('reconnecting refreshes missed list and detail changes without opening the monitor', async () => {
  const store = useGamesStore();
  respond = (config) => config.url === '/games/one' ? game('one') : page([game('one')]);
  await store.fetchGames();
  await store.fetchGame('one');
  wsService.disconnect();
  respond = (config) => config.url === '/games/one'
    ? game('one', 'updated while offline')
    : page([game('one', 'updated while offline'), game('two')]);
  wsService.connect();
  expect(TestSocket.latest.url).toBe('wss://lan.example/ws');
  TestSocket.latest.open();
  await settle();
  expect(store.current?.name).toBe('updated while offline');
  expect(store.games).toHaveLength(2);
});

test('an older list response cannot overwrite a live refresh', async () => {
  const store = useGamesStore();
  let resolveOld!: (result: PaginatedGames) => void;
  respond = () => new Promise<PaginatedGames>((resolve) => { resolveOld = resolve; });
  const pending = store.fetchGames();
  respond = () => page([game('new')]);
  TestSocket.latest.sendEvent('game:created', game('new'));
  await settle();
  resolveOld(page([]));
  await pending;
  expect(store.games.map((item) => item.id)).toEqual(['new']);
});

test('a pending detail response cannot resurrect a deleted game', async () => {
  const store = useGamesStore();
  let resolveOld!: (result: Game) => void;
  respond = () => new Promise<Game>((resolve) => { resolveOld = resolve; });
  const pending = store.fetchGame('one');
  TestSocket.latest.sendEvent('game:deleted', { id: 'one' });
  resolveOld(game('one'));
  await pending;
  expect(store.current).toBeNull();
});

test('events for the previous detail do not cancel navigation to another game', async () => {
  const store = useGamesStore();
  respond = () => game('one');
  await store.fetchGame('one');
  let resolveNext!: (result: Game) => void;
  respond = () => new Promise<Game>((resolve) => { resolveNext = resolve; });
  const pending = store.fetchGame('two');
  TestSocket.latest.sendEvent('game:updated', game('one', 'renamed'));
  TestSocket.latest.sendEvent('game:deleted', { id: 'one' });
  resolveNext(game('two'));
  await pending;
  expect(store.current?.id).toBe('two');
});

test('disposing the store removes its event and reconnect subscriptions', async () => {
  const store = useGamesStore();
  await store.fetchGames();
  store.$dispose();
  requests.length = 0;
  TestSocket.latest.sendEvent('game:created', game('new'));
  wsService.disconnect();
  wsService.connect();
  TestSocket.latest.open();
  await settle();
  expect(requests).toHaveLength(0);
});

test.each(['before', 'after'])('A update completing %s B detail preserves B selection and still updates the A list entry/result', async timing => {
  const store = useGamesStore();
  respond = config => config.url === '/games' ? page([game('A'), game('B')]) : game('A');
  await store.fetchGames();
  await store.fetchGame('A');
  const update = Promise.withResolvers<Game>();
  const detail = Promise.withResolvers<Game>();
  const saved = game('A', 'Saved A');
  respond = config => config.method === 'patch' ? update.promise
    : config.url === '/games/B' ? detail.promise : page([saved, game('B')]);
  const saving = store.updateGame('A', { name: 'Saved A' });
  const reading = store.fetchGame('B');
  if (timing === 'after') {
    detail.resolve(game('B'));
    expect(await reading).toEqual(game('B'));
  }
  update.resolve(saved);
  expect(await saving).toEqual(saved);
  if (timing === 'before') {
    expect(store.current).not.toEqual(saved);
    detail.resolve(game('B'));
    expect(await reading).toEqual(game('B'));
  }
  await settle();
  expect(store.current).toEqual(game('B'));
  expect(store.games.find(item => item.id === 'A')).toEqual(saved);
});

test('superseded A detail returns its own result, never the newer B selection', async () => {
  const store = useGamesStore();
  const a = Promise.withResolvers<Game>();
  respond = config => config.url === '/games/A' ? a.promise : game('B');
  const readingA = store.fetchGame('A');
  expect(await store.fetchGame('B')).toEqual(game('B'));
  a.resolve(game('A'));
  expect(await readingA).toEqual(game('A'));
  expect(store.current).toEqual(game('B'));
});

test.each(['updated', 'deleted'])('same-selection live %s supersedes both pending GET publication and its returned value', async event => {
  const store = useGamesStore();
  const pending = Promise.withResolvers<Game>();
  respond = () => pending.promise;
  const reading = store.fetchGame('A');
  const live = game('A', 'Live A');
  TestSocket.latest.sendEvent(`game:${event}`, event === 'updated' ? live : { id: 'A' });
  pending.resolve(game('A', 'Stale A'));
  const expected = event === 'updated' ? live : null;
  expect(await reading).toEqual(expected);
  expect(store.current).toEqual(expected);
});
