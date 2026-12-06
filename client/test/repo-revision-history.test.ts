import { afterEach, expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import type { AxiosAdapter } from 'axios';
import { api } from '../src/api/axios';
import { getRepoRevisionManifest, listRepoRevisions, promoteRepoRevision, startRepoUpload, startRepoImport } from '../src/api/repos';
import type { RepoItemKind, RepoRevision } from '../src/api/repos';
import { formatBytes, formatDate } from '../src/utils/format';

const generation = '12345678-1234-4234-8234-123456789abc';
const revision = (number: number): RepoRevision => ({ generation, revision: number, sha256: 'a'.repeat(64), size: 12, createdAt: '2026-01-01T00:00:00Z' });
const originalAdapter = api.defaults.adapter;
afterEach(() => { api.defaults.adapter = originalAdapter; });

for (const kind of ['game', 'server'] as const) {
  test(`${kind} revision endpoints and targeted upload preserve the pinned target`, async () => {
    const calls: { url?: string; method?: string; params?: unknown; data?: unknown }[] = [];
    const adapter: AxiosAdapter = async config => {
      calls.push({ url: config.url, method: config.method, params: config.params, data: config.data && JSON.parse(config.data) });
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
    };
    api.defaults.adapter = adapter;
    const target = { itemId: 'target-1', generation, expectedLatestRevision: 7 };
    await listRepoRevisions(2, kind, 'target-1', 4);
    await getRepoRevisionManifest(2, kind, 'target-1', revision(3));
    await promoteRepoRevision(2, kind, 'target-1', revision(3), 7);
    await startRepoUpload(2, kind, 'local-1', target);
    const selection = { generation, revision: 3, sha256: 'a'.repeat(64), size: 12 };
    await startRepoImport(2, kind, 'target-1', selection.size, selection);
    const base = `/repos/2/${kind === 'game' ? 'games' : 'servers'}`;
    expect(calls).toEqual([
      { url: `${base}/target-1/versions`, method: 'get', params: { before: 4 }, data: undefined },
      { url: `${base}/target-1/versions/${generation}/3/manifest`, method: 'get', params: undefined, data: undefined },
      { url: `${base}/target-1/versions/${generation}/3/promote`, method: 'post', params: undefined, data: { expectedLatestRevision: 7 } },
      { url: `${base}/upload-jobs`, method: 'post', params: undefined, data: { [kind === 'game' ? 'gameId' : 'serverId']: 'local-1', target } },
      { url: `${base}/target-1/import-jobs`, method: 'post', params: undefined, data: { listedBytes: 12, selectedRevision: selection } },
    ]);
  });
}

for (const kind of ['game', 'server'] as const) {
  test(`${kind} detail picker passes the explicit target and keeps ordinary uploads untargeted`, async () => {
    const viewName = kind === 'game' ? 'RepoGamesView' : 'RepoServersView';
    const viewSource = await Bun.file(new URL(`../src/views/${viewName}.vue`, import.meta.url)).text();
    const script = compileScript(parse(viewSource).descriptor, { id: viewName, genDefaultAs: 'component' });
    const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(script.content).replace(/^import .*? from .*?;?\s*$/gm, '');
    const calls: unknown[][] = [];
    const store = Vue.reactive({ uploadJobs: [], dismissedUploadIds: [],
      isUploading: () => false, isUploadingServer: () => false,
      uploadGameToRepo: async (...args: unknown[]) => { calls.push(args); return {}; },
      uploadServerToRepo: async (...args: unknown[]) => { calls.push(args); return {}; },
    });
    const auth = { user: { id: 1, role: 'admin' } };
    const mockRefs = { current: Vue.ref({ hasAuthToken: true }), healthMap: Vue.ref({}),
      remoteGames: Vue.ref([]), remoteMeta: Vue.ref({}), remoteLoading: Vue.ref(false),
      remoteServers: Vue.ref([]), remoteServerMeta: Vue.ref({}), remoteServerLoading: Vue.ref(false) };
    const dependencies = {
      _defineComponent: Vue.defineComponent, ref: Vue.ref, computed: Vue.computed, watch: Vue.watch,
      onMounted: () => {}, onUnmounted: () => {}, storeToRefs: () => mockRefs,
      useRouter: () => ({}), useRoute: () => ({ params: { id: '2' } }),
      useReposStore: () => store, useAuthStore: () => auth, useRepoImportsStore: () => ({}),
      useRepoImportCompatibility: () => ({ pending: Vue.ref(null), busyId: Vue.ref(null), error: Vue.ref(''), check() {}, confirm() {}, cancel() {} }),
      listGames: async () => ({ items: [] }), listServers: async () => ({ items: [] }),
      PageLayout: {}, Pagination: {}, RepoImportProgress: {}, RepoCompatibilityWarning: {},
      RepoUploadConnectionStatus: {}, RepoUploadProgress: {}, RepoRevisionHistory: {}, RepoGameUpgradeMatches: {},
    };
    const component = new Function(...Object.keys(dependencies), `${javascript}\nreturn component;`)(...Object.values(dependencies));
    const scope = Vue.effectScope();
    const state = scope.run(() => component.setup({}, { expose() {} }));
    const target = { itemId: 'target-1', generation, expectedLatestRevision: 7 };
    state.openUpload(target);
    if (kind === 'game') state.selectedLocalGame.value = { id: 'local-1' };
    else state.selectedLocalServer.value = { id: 'local-1' };
    await state.confirmUpload();
    state.openUpload();
    if (kind === 'game') state.selectedLocalGame.value = { id: 'local-1' };
    else state.selectedLocalServer.value = { id: 'local-1' };
    await state.confirmUpload();
    expect(calls).toEqual([[2, 'local-1', target], [2, 'local-1', undefined]]);
    const refreshes: string[] = [];
    state.history.value = { refresh: (message: string) => { refreshes.push(message); } };
    state.showDetails.value = true;
    if (kind === 'game') state.selectedGame.value = { id: 'target-1' };
    else state.selectedServer.value = { id: 'target-1' };
    (store.uploadJobs as any[]).push({ id: 'job-1', kind, repoId: 2, target, status: 'failed',
      error: { code: 'CONFLICT' }, createdAt: '2026-01-01', updatedAt: '2026-01-01' });
    await settle();
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]).toContain('repository changed');
    scope.stop();
  });
}

const source = await Bun.file(new URL('../src/components/RepoRevisionHistory.vue', import.meta.url)).text();
const compiled = compileScript(parse(source).descriptor, { id: 'history', genDefaultAs: 'component' });
const code = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content).replace(/^import .*? from .*?;?\s*$/gm, '');

function history(kind: RepoItemKind, responses: {
  list: (before?: number) => Promise<{ items: RepoRevision[]; nextBefore: number | null }>;
  promote?: (selected: RepoRevision, expected: number) => Promise<unknown>;
}) {
  let mounted: (() => void) | undefined;
  let unmounted: (() => void) | undefined;
  const events: string[] = [];
  const dependencies = {
    _defineComponent: Vue.defineComponent, ref: Vue.ref,
    onMounted: (callback: () => void) => { mounted = callback; },
    onUnmounted: (callback: () => void) => { unmounted = callback; },
    listRepoRevisions: (_repo: number, _kind: RepoItemKind, _item: string, before?: number) => responses.list(before),
    getRepoRevisionManifest: async () => ({ id: 'target-1' }),
    promoteRepoRevision: (_repo: number, _kind: RepoItemKind, _item: string, selected: RepoRevision, expected: number) => responses.promote?.(selected, expected),
    formatBytes, formatDate,
  };
  const component = new Function(...Object.keys(dependencies), `${code}\nreturn component;`)(...Object.values(dependencies));
  const scope = Vue.effectScope();
  const state = scope.run(() => component.setup({ repoId: 2, kind, itemId: 'target-1', itemName: 'Target', canWrite: true },
    { expose() {}, emit: (name: string) => events.push(name) }));
  mounted?.();
  return { state, events, stop() { unmounted?.(); scope.stop(); } };
}

async function settle() {
  for (let count = 0; count < 10; count++) { await Promise.resolve(); await Vue.nextTick(); }
}

for (const kind of ['game', 'server'] as const) {
  test(`${kind} history pages on demand and promotes using the originally pinned latest revision`, async () => {
    const requests: (number | undefined)[] = [];
    const promotions: unknown[] = [];
    const panel = history(kind, {
      list: async before => { requests.push(before); return before ? { items: [revision(3)], nextBefore: null } : { items: [revision(7), revision(4)], nextBefore: 4 }; },
      promote: async (selected, expected) => { promotions.push([selected.revision, expected]); },
    });
    await settle();
    expect(requests).toEqual([undefined]);
    expect(panel.state.latest.value.revision).toBe(7);
    await panel.state.older();
    expect(requests).toEqual([undefined, 4]);
    expect(panel.state.items.value[0].revision).toBe(3);
    panel.state.askPromote(revision(3));
    await panel.state.promote();
    expect(promotions).toEqual([[3, 7]]);
    expect(requests).toEqual([undefined, 4, undefined]);
    expect(panel.events).toEqual(['changed']);
    panel.stop();
  });

  test(`${kind} promotion conflict refreshes without retrying`, async () => {
    let reads = 0;
    let writes = 0;
    const panel = history(kind, {
      list: async () => ({ items: [revision(++reads === 1 ? 7 : 8)], nextBefore: null }),
      promote: async () => { writes++; throw { response: { status: 409 } }; },
    });
    await settle();
    panel.state.askPromote(revision(3));
    await panel.state.promote();
    expect(writes).toBe(1);
    expect(panel.state.latest.value.revision).toBe(8);
    expect(panel.state.confirmRevision.value).toBeNull();
    expect(panel.state.notice.value).toContain('changed');
    panel.stop();
  });

  test(`${kind} legacy and missing endpoints fail closed`, async () => {
    const panel = history(kind, { list: async () => { throw { response: { status: 404 } }; } });
    await settle();
    expect(panel.state.latest.value).toBeNull();
    expect(panel.state.error.value).toContain('unversioned');
    panel.stop();
  });

  test(`${kind} requires a valid revision before emitting an import`, async () => {
    const panel = history(kind, { list: async () => ({ items: [revision(7), revision(3)], nextBefore: null }) });
    await settle();
    expect(panel.state.validSelection(revision(3))).toBe(true);
    expect(panel.state.validSelection({ ...revision(3), sha256: 'invalid' })).toBe(false);
    panel.state.importRevision.value = revision(3);
    panel.state.confirmImport();
    expect(panel.events).toEqual(['import']);
    expect(panel.state.importRevision.value).toBeNull();
    panel.stop();
  });
}