import { afterEach, expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import type { AxiosAdapter } from 'axios';
import * as Vue from 'vue';
import { api } from '../src/api/axios';
import { getGameRepositoryUpgrade, upgradeGameRepository } from '../src/api/games';
import type { GameRepositoryUpgradeStatus } from '../src/api/games';
import { acknowledgeGameUpgrade, gameUpgradeState, refreshGameUpgrade, submitGameUpgrade, upgradeTarget } from '../src/services/game-repository-upgrade';

const generation = '12345678-1234-4234-8234-123456789abc';
const digest = 'a'.repeat(64);
const token = 'b'.repeat(64);
const status = (revision = 2): GameRepositoryUpgradeStatus => ({
  status: 'update_available',
  current: { generation, revision: 1, digest },
  latest: { generation, revision, digest },
  localToken: token,
});
const target = { generation, revision: 2, digest, localToken: token };
const originalAdapter = api.defaults.adapter;
afterEach(() => { api.defaults.adapter = originalAdapter; });

test('upgrade API sends the exact pinned target without a request timeout', async () => {
  const calls: unknown[] = [];
  api.defaults.adapter = async config => {
    calls.push({ url: config.url, method: config.method, timeout: config.timeout, data: config.data && JSON.parse(config.data) });
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };
  await getGameRepositoryUpgrade('game/one');
  await upgradeGameRepository('game/one', target);
  expect(calls).toEqual([
    { url: '/games/game%2Fone/repository-upgrade', method: 'get', timeout: 0, data: undefined },
    { url: '/games/game%2Fone/repository-upgrade', method: 'post', timeout: 0, data: target },
  ]);
});

test('eligibility fails closed for non-updates and invalid provenance or targets', () => {
  expect(upgradeTarget(status())).toEqual(target);
  for (const value of ['not_tracked', 'unavailable', 'missing', 'unsupported', 'recreated', 'up_to_date'] as const) {
    expect(upgradeTarget({ ...status(), status: value })).toBeNull();
  }
  expect(upgradeTarget({ ...status(), latest: null })).toBeNull();
  expect(upgradeTarget({ ...status(), localToken: 'invalid' })).toBeNull();
  expect(upgradeTarget({ ...status(), latest: { generation, revision: 1, digest } })).toBeNull();
  expect(upgradeTarget({ ...status(), latest: { generation: 'invalid', revision: 2, digest } })).toBeNull();
  expect(upgradeTarget({ ...status(), current: { generation, revision: 1, digest: 'bad' } })).toBeNull();
});

test('conflicts refresh status but never resubmit a stale review', async () => {
  let reads = 0;
  let writes = 0;
  api.defaults.adapter = async config => {
    if (config.method === 'post') { writes++; throw { response: { status: 409 } }; }
    reads++;
    return { data: status(reads === 1 ? 2 : 3), status: 200, statusText: 'OK', headers: {}, config };
  };
  await refreshGameUpgrade('conflict');
  await submitGameUpgrade('conflict', target);
  expect(writes).toBe(1);
  expect(reads).toBe(2);
  expect(gameUpgradeState('conflict').status?.latest?.revision).toBe(3);
  expect(gameUpgradeState('conflict').message).toContain('changed');
  await submitGameUpgrade('conflict', target);
  expect(writes).toBe(1);
});

test('uncertain failures lock submissions until a fresh check and explicit acknowledgement', async () => {
  let writes = 0;
  api.defaults.adapter = async config => {
    if (config.method === 'post') { writes++; throw new Error('connection lost'); }
    return { data: status(), status: 200, statusText: 'OK', headers: {}, config };
  };
  await refreshGameUpgrade('uncertain');
  await submitGameUpgrade('uncertain', target);
  const state = gameUpgradeState('uncertain');
  expect(state.uncertain).toBe(true);
  expect(state.status).toBeNull();
  await refreshGameUpgrade('uncertain');
  expect(state.checkedAfterFailure).toBe(true);
  await submitGameUpgrade('uncertain', target);
  expect(writes).toBe(1);
});

test('in-flight upgrades stay shared across views and cannot be submitted twice', async () => {
  let finish: (() => void) | undefined;
  let writes = 0;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  api.defaults.adapter = async config => {
    if (config.method === 'post') { writes++; await pending; }
    return { data: status(), status: 200, statusText: 'OK', headers: {}, config };
  };
  await refreshGameUpgrade('pending');
  const request = submitGameUpgrade('pending', target);
  expect(gameUpgradeState('pending').busy).toBe(true);
  await submitGameUpgrade('pending', target);
  expect(writes).toBe(1);
  finish!();
  await request;
  expect(gameUpgradeState('pending').busy).toBe(false);
  expect(gameUpgradeState('pending').completed).toBe(1);
});

test('reload marker requires a successful check and acknowledgement before unlocking', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const values = new Map<string, string>([['game-upgrade:restored', 'uncertain']]);
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
  try {
    const restored = gameUpgradeState('restored');
    expect(restored.uncertain).toBe(true);
    acknowledgeGameUpgrade('restored');
    expect(restored.uncertain).toBe(true);
    api.defaults.adapter = async config => ({ data: status(), status: 200, statusText: 'OK', headers: {}, config });
    await refreshGameUpgrade('restored');
    acknowledgeGameUpgrade('restored');
    expect(restored.uncertain).toBe(false);
    expect(values.has('game-upgrade:restored')).toBe(false);

    let finish: (() => void) | undefined;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    api.defaults.adapter = async config => {
      if (config.method === 'post') await pending;
      return { data: status(), status: 200, statusText: 'OK', headers: {}, config };
    };
    await refreshGameUpgrade('persisted-pending');
    const request = submitGameUpgrade('persisted-pending', target);
    expect(values.get('game-upgrade:persisted-pending')).toBe('uncertain');
    finish!();
    await request;
    expect(values.has('game-upgrade:persisted-pending')).toBe(false);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('review pins the selected target and unmount does not discard an in-flight request', async () => {
  const source = await Bun.file(new URL('../src/components/GameRepositoryUpgrade.vue', import.meta.url)).text();
  const script = compileScript(parse(source).descriptor, { id: 'upgrade', genDefaultAs: 'component' });
  const code = new Bun.Transpiler({ loader: 'ts' }).transformSync(script.content).replace(/^import .*? from .*?;?\s*$/gm, '');
  let finish: (() => void) | undefined;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  let posted: unknown;
  api.defaults.adapter = async config => {
    if (config.method === 'post') { posted = JSON.parse(config.data); await pending; }
    return { data: status(), status: 200, statusText: 'OK', headers: {}, config };
  };
  let unmount: (() => void) | undefined;
  const events: string[] = [];
  const dependencies = {
    _defineComponent: Vue.defineComponent, computed: Vue.computed, ref: Vue.ref, watch: Vue.watch,
    onUnmounted: (callback: () => void) => { unmount = callback; },
    acknowledgeGameUpgrade, gameUpgradeState, refreshGameUpgrade, submitGameUpgrade, upgradeTarget,
  };
  const component = new Function(...Object.keys(dependencies), `${code}\nreturn component;`)(...Object.values(dependencies));
  const scope = Vue.effectScope();
  const view = scope.run(() => component.setup({ gameId: 'panel-pending', gameName: 'Game' },
    { expose() {}, emit: (name: string) => events.push(name) }));
  for (let count = 0; count < 10; count++) { await Promise.resolve(); await Vue.nextTick(); }
  view.openReview();
  expect(view.review.value).toEqual(target);
  const request = view.confirm();
  expect(posted).toEqual(target);
  expect(gameUpgradeState('panel-pending').busy).toBe(true);
  unmount?.();
  scope.stop();
  finish!();
  await request;
  await Vue.nextTick();
  expect(gameUpgradeState('panel-pending').completed).toBe(1);
  expect(events).toEqual([]);
});

test('repository lookup requests pages on demand and matches provenance without status fanout', async () => {
  const source = await Bun.file(new URL('../src/components/RepoGameUpgradeMatches.vue', import.meta.url)).text();
  const script = compileScript(parse(source).descriptor, { id: 'matches', genDefaultAs: 'component' });
  const code = new Bun.Transpiler({ loader: 'ts' }).transformSync(script.content).replace(/^import .*? from .*?;?\s*$/gm, '');
  const requests: number[] = [];
  let unmount: (() => void) | undefined;
  const dependencies = {
    _defineComponent: Vue.defineComponent, ref: Vue.ref, onUnmounted: (callback: () => void) => { unmount = callback; },
    listGames: async ({ page }: { page: number }) => {
      requests.push(page);
      return { meta: { page, totalPages: 2 }, items: page === 1
        ? [{ id: 'other', sourceRepoId: 3, sourceGameId: 'remote' }]
        : [{ id: 'match', sourceRepoId: 2, sourceGameId: 'remote' }, { id: 'wrong', sourceRepoId: 2, sourceGameId: 'other' }] };
    },
    GameRepositoryUpgrade: {},
  };
  const component = new Function(...Object.keys(dependencies), `${code}\nreturn component;`)(...Object.values(dependencies));
  const scope = Vue.effectScope();
  const view = scope.run(() => component.setup({ repoId: 2, itemId: 'remote' }, { expose() {} }));
  expect(requests).toEqual([]);
  await view.load(1);
  expect(view.matches.value).toEqual([]);
  await view.load(2);
  expect(view.matches.value.map((game: { id: string }) => game.id)).toEqual(['match']);
  expect(requests).toEqual([1, 2]);
  unmount?.();
  scope.stop();
});

test('upgrade UI is admin-only and warns about replacement, preserved links and servers', async () => {
  const detail = await Bun.file(new URL('../src/views/GameDetailView.vue', import.meta.url)).text();
  const repo = await Bun.file(new URL('../src/views/RepoGamesView.vue', import.meta.url)).text();
  const component = await Bun.file(new URL('../src/components/GameRepositoryUpgrade.vue', import.meta.url)).text();
  expect(detail).toContain('<GameRepositoryUpgrade v-if="isAdmin"');
  expect(repo).toContain('<RepoGameUpgradeMatches v-if="auth.user?.role === \'admin\'"');
  expect(component).toContain('metadata, scripts, artwork and archive will be replaced');
  expect(component).toContain('Existing file associations remain');
  expect(component).toContain('not redeployed or restarted');
  expect(component).toContain('progress is not available');
});