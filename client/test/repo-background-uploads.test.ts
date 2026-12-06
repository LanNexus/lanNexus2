import { afterEach, beforeEach, expect, test } from 'bun:test';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import { createPinia, disposePinia, setActivePinia, storeToRefs } from 'pinia';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api/axios';
import { useAuthStore } from '../src/stores/auth';
import { useReposStore } from '../src/stores/repos';
import { wsService } from '../src/services/websocket';
import type { RepoUploadJob, RepoUploadUpdate } from '../src/api/repos';
import { formatBytes, formatDate, formatRemaining } from '../src/utils/format';

type Snapshot = { instanceId: string; items: RepoUploadJob[] };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function job(overrides: Partial<RepoUploadJob> = {}): RepoUploadJob {
  return { id: 'upload-1', kind: 'game', repoId: 7, gameId: 'local-game', gameName: 'Local Game',
    status: 'running', phase: 'preparing', revision: 1,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    finishedAt: null, error: null, ...overrides };
}
function snapshot(items: RepoUploadJob[] = [], instanceId = 'process-a'): Snapshot {
  return { instanceId, items };
}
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
  event(type: string, payload: unknown = {}) {
    this.onmessage?.({ data: JSON.stringify({ type, payload }) });
  }
}
function event(value = job(), instanceId = 'process-a') {
  TestSocket.latest.event('repo:upload:updated', { instanceId, job: value });
}
async function settle() {
  for (let i = 0; i < 12; i++) { await Promise.resolve(); await Vue.nextTick(); }
}

const originalAdapter = api.defaults.adapter;
const globals = ['window', 'WebSocket'] as const;
const originals = globals.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
let pinia: ReturnType<typeof createPinia>;
let requests: InternalAxiosRequestConfig[];
let respond: (request: InternalAxiosRequestConfig) => unknown | Promise<unknown>;
const scopes: ReturnType<typeof Vue.effectScope>[] = [];
beforeEach(() => {
  Object.defineProperty(globalThis, 'window', { configurable: true,
    value: { location: { protocol: 'https:', host: 'lan.example' } } });
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: TestSocket });
  pinia = createPinia();
  setActivePinia(pinia);
  useAuthStore().user = { id: 1, email: 'admin@example.com', displayName: 'Admin', role: 'admin' };
  requests = [];
  respond = () => snapshot();
  const adapter: AxiosAdapter = async (config) => {
    requests.push(config);
    return { data: await respond(config), status: config.method === 'post' ? 202 : 200,
      statusText: 'OK', headers: {}, config };
  };
  api.defaults.adapter = adapter;
  wsService.connect();
  TestSocket.latest.open();
});
afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop());
  disposePinia(pinia);
  wsService.disconnect();
  api.defaults.adapter = originalAdapter;
  globals.forEach((name, index) => {
    const descriptor = originals[index];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  });
});

test('acceptance uses the background endpoint and a terminal event before POST cannot regress', async () => {
  const store = useReposStore();
  const accepted = deferred<RepoUploadUpdate>();
  respond = () => accepted.promise;
  const starting = store.uploadGameToRepo(7, 'local-game');
  expect(store.isUploading(7, 'local-game')).toBe(true);
  await settle();
  expect(requests[0]?.url).toBe('/repos/7/games/upload-jobs');
  expect(requests[0]?.method).toBe('post');
  expect(JSON.parse(requests[0]!.data)).toEqual({ gameId: 'local-game' });
  const completed = job({ revision: 4, status: 'succeeded', phase: 'finalizing' });
  event(completed);
  accepted.resolve({ instanceId: 'process-a', job: job() });
  await starting;
  event(job({ revision: 2, phase: 'uploading' }));
  event(job({ revision: 4, status: 'failed' }));
  expect(store.uploadJobs).toEqual([completed]);
  expect(store.isUploading(7, 'local-game')).toBe(false);
});

test('snapshot eviction preserves jobs added or advanced during the read and leaves other repos alone', async () => {
  const store = useReposStore();
  event(job({ id: 'evicted' }));
  event(job({ id: 'advanced' }));
  event(job({ id: 'other-repo', repoId: 8 }));
  const pending = deferred<Snapshot>();
  respond = () => pending.promise;
  const reading = store.fetchUploadJobs(7);
  event(job({ id: 'advanced', revision: 2, phase: 'uploading' }));
  event(job({ id: 'new' }));
  pending.resolve(snapshot());
  await reading;
  expect(store.uploadJobs.map((item) => [item.id, item.revision])).toEqual([
    ['advanced', 2], ['other-repo', 1], ['new', 1],
  ]);
});

test('newest snapshot wins and stale snapshots cannot replace a newer process event', async () => {
  const store = useReposStore();
  event();
  const old = deferred<Snapshot>();
  respond = () => old.promise;
  const reading = store.fetchUploadJobs(7);
  respond = () => snapshot([job({ revision: 3 })]);
  await store.fetchUploadJobs(7);
  old.resolve(snapshot([job()], 'old-process'));
  await reading;
  expect(store.uploadInstanceId).toBe('process-a');
  expect(store.uploadJobs[0]?.revision).toBe(3);
  const stale = deferred<Snapshot>();
  respond = () => stale.promise;
  const staleRead = store.fetchUploadJobs(7);
  store.dismissUpload('upload-1');
  event(job({ id: 'new-process-job' }), 'process-b');
  stale.resolve(snapshot([job({ revision: 99 })]));
  await staleRead;
  expect(store.uploadInstanceId).toBe('process-b');
  expect(store.uploadJobs.map((item) => item.id)).toEqual(['new-process-job']);
  expect(store.dismissedUploadIds).toEqual([]);
});

test('snapshot merges cannot regress revisions and a fresh process snapshot clears obsolete history', async () => {
  const store = useReposStore();
  const completed = job({ revision: 5, status: 'succeeded' });
  event(completed);
  respond = () => snapshot([job({ revision: 2 })]);
  await store.fetchUploadJobs(7);
  expect(store.uploadJobs).toEqual([completed]);
  store.dismissUpload(completed.id);
  respond = () => snapshot([job({ id: 'replacement' })], 'process-b');
  await store.fetchUploadJobs(7);
  expect(store.uploadInstanceId).toBe('process-b');
  expect(store.uploadJobs.map((item) => item.id)).toEqual(['replacement']);
  expect(store.dismissedUploadIds).toEqual([]);
});

test('recovery waits for connection:ready, backfills tracked repos, and disposal unsubscribes', async () => {
  const store = useReposStore();
  await store.fetchUploadJobs(7);
  await store.fetchUploadJobs(8);
  wsService.disconnect();
  expect(store.uploadConnected).toBe(false);
  requests.length = 0;
  respond = (request) => snapshot([job({ repoId: request.url!.includes('/8/') ? 8 : 7,
    id: request.url!, status: 'succeeded', revision: 4 })]);
  wsService.connect();
  TestSocket.latest.open();
  await settle();
  expect(requests).toHaveLength(0);
  TestSocket.latest.event('connection:ready');
  await settle();
  expect(requests.map((request) => request.url).sort()).toEqual([
    '/repos/7/upload-jobs', '/repos/8/upload-jobs',
  ]);
  expect(store.uploadJobs).toHaveLength(2);
  expect(store.uploadConnected).toBe(true);
  store.$dispose();
  requests.length = 0;
  TestSocket.latest.event('connection:ready');
  event(job({ id: 'ignored' }));
  await settle();
  expect(requests).toHaveLength(0);
  expect(store.uploadJobs).toHaveLength(2);
});

test.each(['logout', 'demotion', 'account switch'])('%s clears private upload state and invalidates pending responses', async (change) => {
  const store = useReposStore();
  event();
  store.dismissUpload('upload-1');
  store.uploadSyncErrors = { 7: 'stale status' };
  const pending = deferred<Snapshot>();
  const accepted = deferred<RepoUploadUpdate>();
  respond = (request) => request.method === 'post' ? accepted.promise : pending.promise;
  const reading = store.fetchUploadJobs(7);
  const starting = store.uploadGameToRepo(7, 'second-game');
  const auth = useAuthStore();
  auth.user = change === 'logout' ? null : { ...auth.user!,
    id: change === 'account switch' ? 2 : 1, role: change === 'demotion' ? 'user' : 'admin' };
  expect(store.uploadJobs).toEqual([]);
  expect(store.uploadInstanceId).toBeNull();
  expect(store.uploadingKeys).toEqual([]);
  expect(store.dismissedUploadIds).toEqual([]);
  expect(store.uploadSyncErrors).toEqual({});
  pending.resolve(snapshot([job()]));
  accepted.resolve({ instanceId: 'process-a', job: job() });
  await Promise.all([reading, starting]);
  expect(store.uploadJobs).toEqual([]);
  requests.length = 0;
  TestSocket.latest.event('connection:ready');
  await settle();
  expect(requests).toHaveLength(0);
});

test('lost acceptance response reconciles status rather than inventing a failed job', async () => {
  const store = useReposStore();
  respond = (request) => {
    if (request.method === 'post') throw new Error('response lost');
    return snapshot([job()]);
  };
  await expect(store.uploadGameToRepo(7, 'local-game')).rejects.toThrow('response lost');
  await settle();
  expect(store.uploadJobs).toEqual([job()]);
  expect(store.isUploading(7, 'local-game')).toBe(true);
  respond = () => { throw new Error('snapshot unavailable'); };
  await store.fetchUploadJobs(7);
  expect(store.uploadJobs).toEqual([job()]);
  expect(store.uploadSyncErrors[7]).toContain('out of date');
});

// Execute the real SFC script and template with the real Pinia store. Only
// lifecycle registration/router/icons are injected; HTTP and sockets stay at
// the same external boundaries as the store tests above.
const source = await Bun.file(new URL('../src/views/RepoGamesView.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'repo-background', genDefaultAs: 'component' });
const transpiler = new Bun.Transpiler({ loader: 'ts' });
const javascript = transpiler.transformSync(compiled.content).replace(/^import .*? from .*?;?\s*$/gm, '');
const template = compileTemplate({ source: descriptor.template!.content,
  filename: 'RepoGamesView.vue', id: 'repo-background', compilerOptions: {
    bindingMetadata: compiled.bindings, expressionPlugins: ['typescript'],
  } });
function makeRender(code: string) {
  const renderDeps: Record<string, unknown> = {};
  const renderCode = code.replace(/import \{([^}]+)\} from "vue"/g, (_, names: string) => {
    for (const name of names.split(',')) {
      const [original, alias] = name.trim().split(/\s+as\s+/);
      renderDeps[alias ?? original!] = original === 'resolveComponent' ? (name: string) => name
        : (Vue as Record<string, unknown>)[original!];
    }
    return '';
  }).replace('export function render', 'function render');
  return new Function(...Object.keys(renderDeps), `${transpiler.transformSync(renderCode)}\nreturn render;`)(...Object.values(renderDeps));
}
const render = makeRender(template.code);
const progressSource = await Bun.file(new URL('../src/components/RepoUploadProgress.vue', import.meta.url)).text();
const { descriptor: progressDescriptor } = parse(progressSource);
const progressScript = compileScript(progressDescriptor, { id: 'repo-upload-progress', genDefaultAs: 'component' });
const progressJavascript = transpiler.transformSync(progressScript.content).replace(/^import .*? from .*?;?\s*$/gm, '');
const progressComponent = new Function('_defineComponent', 'computed', 'formatBytes', 'formatRemaining',
  `${progressJavascript}\nreturn component;`)(Vue.defineComponent, Vue.computed, formatBytes, formatRemaining);
const progressTemplate = compileTemplate({ source: progressDescriptor.template!.content,
  filename: 'RepoUploadProgress.vue', id: 'repo-upload-progress', compilerOptions: {
    bindingMetadata: progressScript.bindings, expressionPlugins: ['typescript'],
  } });
const renderProgress = makeRender(progressTemplate.code);
function view() {
  const store = useReposStore();
  const scope = Vue.effectScope();
  scopes.push(scope);
  const deps = { _defineComponent: Vue.defineComponent, ref: Vue.ref, computed: Vue.computed,
    watch: Vue.watch, onMounted: () => {}, onUnmounted: () => {}, storeToRefs,
    useRouter: () => ({ push() {}, replace() {} }), useRoute: () => ({ params: { id: '7' } }),
    useReposStore, useAuthStore, useRepoImportsStore: () => ({ jobs: [], dismissedIds: [] }),
    useRepoImportCompatibility: () => ({ pending: Vue.ref(null), busyId: Vue.ref(null), error: Vue.ref(''), check() {}, confirm() {}, cancel() {} }),
    listGames: () => {}, formatBytes, formatDate,
    PageLayout: 'PageLayout', Pagination: 'Pagination', Check: 'Check',
    HardDriveDownload: 'HardDriveDownload', Trash2: 'Trash2', Upload: 'Upload', X: 'X',
    RepoImportProgress: 'RepoImportProgress', RepoCompatibilityWarning: 'RepoCompatibilityWarning',
    RepoUploadConnectionStatus: 'RepoUploadConnectionStatus', RepoUploadProgress: 'RepoUploadProgress',
    RepoRevisionHistory: 'RepoRevisionHistory', RepoGameUpgradeMatches: 'RepoGameUpgradeMatches' };
  const component = new Function(...Object.keys(deps), `${javascript}\nreturn component;`)(...Object.values(deps));
  const state = scope.run(() => component.setup({}, { expose() {} }));
  return { store, state, screen() {
    const progressJobs: RepoUploadJob[] = [];
    const tree = render({}, [], {}, Vue.proxyRefs(state), {}, {});
    function text(node: any): string {
      if (typeof node === 'string') return node;
      if (!node || typeof node !== 'object' || node.type === Vue.Comment) return '';
      if (node.type === 'RepoUploadProgress') {
        progressJobs.push(node.props.job);
        const progressState = scope.run(() => progressComponent.setup(node.props, { expose() {} }));
        return text(renderProgress({}, [], node.props, Vue.proxyRefs(progressState), {}, {}));
      }
      const children = Array.isArray(node.children) ? node.children
        : typeof node.children === 'string' ? [node.children]
          : typeof node.children?.default === 'function' ? node.children.default() : [];
      return children.map(text).join(' ');
    }
    return { text: text(tree), progressJobs };
  } };
}

test('terminal success refreshes the current page/search exactly once, not the upload-start query', async () => {
  const { store, state } = view();
  state.currentPage.value = 3;
  store.setRemoteSearch('current filter');
  respond = () => ({ items: [], meta: { page: 3, perPage: 20, total: 0, totalPages: 0 } });
  event();
  await settle();
  expect(requests).toHaveLength(0);
  event(job({ revision: 4, status: 'succeeded' }));
  await settle();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe('/repos/7/games');
  expect(requests[0]?.params).toEqual({ page: 3, search: 'current filter' });
  event(job({ revision: 4, status: 'succeeded' }));
  await settle();
  expect(requests).toHaveLength(1);
});

test('remote list failure does not hide pending/uncertain upload cards or their recovery actions', async () => {
  const screen = view();
  event();
  event(job({ id: 'failed', gameId: 'failed-game', gameName: 'Failed Game', status: 'failed',
    error: { code: 'BAD_GATEWAY', message: 'Remote commit could not be confirmed', outcomeUnknown: true } }));
  respond = () => { throw new Error('remote unavailable'); };
  await screen.state.loadRemoteGames();
  const { text, progressJobs } = screen.screen();
  expect(text).toContain('Failed to load games from this repository.');
  expect(text).toContain('Local Game');
  expect(progressJobs).toEqual([job(), job({ id: 'failed', gameId: 'failed-game', gameName: 'Failed Game', status: 'failed',
    error: { code: 'BAD_GATEWAY', message: 'Remote commit could not be confirmed', outcomeUnknown: true } })]);
  expect(text).toContain('Checking files');
  expect(text).toContain('The upload continues in the background.');
  expect(text).toContain('Failed Game');
  expect(text).toContain('Upload outcome uncertain');
  expect(text).toContain('Remote commit could not be confirmed');
  expect(text).toContain('Dismiss');
  expect(text).not.toContain('No games found');
  screen.store.dismissUpload('failed');
  const afterDismiss = screen.screen();
  expect(afterDismiss.text).not.toContain('Failed Game');
  expect(afterDismiss.text).toContain('Local Game');
  expect(afterDismiss.progressJobs).toEqual([job()]);
});
