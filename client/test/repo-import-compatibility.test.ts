import { afterEach, expect, test } from 'bun:test';
import type { AxiosAdapter } from 'axios';
import { effectScope, ref } from 'vue';
import * as Vue from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { api } from '../src/api/axios';
import { getRepoImportCompatibility, type RepoImportCompatibility } from '../src/api/repos';
import { useRepoImportCompatibility } from '../src/composables/useRepoImportCompatibility';

const originalAdapter = api.defaults.adapter;
afterEach(() => { api.defaults.adapter = originalAdapter; });

test.each(['game', 'server'] as const)('requests %s compatibility using an encoded item ID', async (kind) => {
  const result = { sourceVersion: null, localVersion: '2.0', status: 'unknown' } as const;
  let url: string | undefined;
  const adapter: AxiosAdapter = async (config) => {
    url = config.url;
    return { data: result, status: 200, statusText: 'OK', headers: {}, config };
  };
  api.defaults.adapter = adapter;
  expect(await getRepoImportCompatibility(7, kind, 'item/1')).toEqual(result);
  expect(url).toBe(`/repos/7/${kind === 'game' ? 'games' : 'servers'}/item%2F1/compatibility`);
});

test.each(['game', 'server'] as const)('%s historical warning retains the exact selected revision', async kind => {
  const selectedRevision = { generation: '12345678-1234-4234-8234-123456789abc', revision: 2, sha256: 'a'.repeat(64), size: 99 };
  const calls: unknown[] = [];
  let params: unknown;
  api.defaults.adapter = async config => {
    params = config.params;
    return { data: { status: 'too_old', sourceVersion: '1.0.0', localVersion: '2.0.0' }, status: 200, statusText: 'OK', headers: {}, config };
  };
  const scope = effectScope();
  const flow = scope.run(() => useRepoImportCompatibility(ref(7), () => '7', () => 'admin', kind,
    async (_repo, _item, revision) => { calls.push(revision); return true; }, () => {}))!;
  await flow.check(item, 7, selectedRevision);
  expect(params).toEqual(selectedRevision);
  expect(flow.pending.value?.compatibility.status).toBe('too_old');
  expect(calls).toEqual([]);
  await flow.confirm();
  expect(calls).toEqual([selectedRevision]);
  scope.stop();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const item = { id: 'item-1', name: 'Example', size: 12 };
function setup(kind: 'game' | 'server' = 'game') {
  const repo = ref(7);
  const session = ref('1:admin');
  const calls: Array<{ repo: number; item: typeof item }> = [];
  const started: typeof item[] = [];
  const startCalled = deferred<void>();
  let startResult: Promise<boolean> = Promise.resolve(true);
  const scope = effectScope();
  const flow = scope.run(() => useRepoImportCompatibility(repo, () => String(repo.value), () => session.value, kind,
    async (repoId, selected: typeof item) => { calls.push({ repo: repoId, item: selected }); startCalled.resolve(); return startResult; },
    (selected) => started.push(selected)))!;
  return { repo, session, calls, started, flow, scope, startCalled: startCalled.promise,
    setStartResult: (value: Promise<boolean>) => { startResult = value; } };
}

function respond(value: RepoImportCompatibility | Promise<RepoImportCompatibility>) {
  api.defaults.adapter = async (config) => ({ data: await value, status: 200, statusText: 'OK', headers: {}, config });
}

test.each(['game', 'server'] as const)('%s compatible imports immediately and blocks duplicate clicks', async (kind) => {
  const screen = setup(kind);
  const response = deferred<RepoImportCompatibility>();
  respond(response.promise);
  const first = screen.flow.check(item);
  await screen.flow.check(item);
  expect(screen.flow.busyId.value).toBe(item.id);
  expect(screen.calls).toHaveLength(0);
  response.resolve({ status: 'compatible', sourceVersion: '1.2', localVersion: '1.2' });
  await first;
  expect(screen.calls).toEqual([{ repo: 7, item }]);
  expect(screen.started).toEqual([item]);
  expect(screen.flow.pending.value).toBeNull();
  expect(screen.flow.busyId.value).toBeNull();
  screen.scope.stop();
});

test.each(['too_old', 'newer', 'unknown'] as const)('%s requires explicit confirmation, once', async (status) => {
  const screen = setup();
  const importing = deferred<boolean>();
  screen.setStartResult(importing.promise);
  const compatibility = { status, sourceVersion: status === 'unknown' ? null : '1.0', localVersion: '2.0' };
  respond(compatibility);
  await screen.flow.check(item);
  expect(screen.flow.pending.value).toEqual({ repoId: 7, item, compatibility });
  expect(screen.calls).toHaveLength(0);
  const first = screen.flow.confirm();
  await screen.flow.confirm();
  await screen.flow.check(item);
  expect(screen.calls).toEqual([{ repo: 7, item }]);
  importing.resolve(true);
  await first;
  expect(screen.flow.busyId.value).toBeNull();
  screen.scope.stop();
});

test('confirmation keeps the selected repository for aggregated results', async () => {
  const screen = setup();
  let url = '';
  api.defaults.adapter = async (config) => {
    url = config.url ?? '';
    return { data: { status: 'newer', sourceVersion: '3.0.0', localVersion: '2.0.0' }, status: 200, statusText: 'OK', headers: {}, config };
  };
  await screen.flow.check(item, 42);
  expect(url).toBe('/repos/42/games/item-1/compatibility');
  await screen.flow.confirm();
  expect(screen.calls).toEqual([{ repo: 42, item }]);
  screen.scope.stop();
});

test('cancel closes warning and ignores a delayed preflight', async () => {
  const screen = setup();
  respond({ status: 'newer', sourceVersion: '3', localVersion: '2' });
  await screen.flow.check(item);
  screen.flow.cancel();
  await screen.flow.confirm();
  expect(screen.calls).toHaveLength(0);
  const response = deferred<RepoImportCompatibility>();
  respond(response.promise);
  const checking = screen.flow.check(item);
  screen.flow.cancel();
  response.resolve({ status: 'compatible', sourceVersion: '2', localVersion: '2' });
  await checking;
  expect(screen.calls).toHaveLength(0);
  expect(screen.flow.pending.value).toBeNull();
  expect(screen.flow.busyId.value).toBeNull();
  screen.scope.stop();
});

test('changing repositories clears an open warning before confirmation', async () => {
  const screen = setup();
  respond({ status: 'too_old', sourceVersion: '1', localVersion: '2' });
  await screen.flow.check(item);
  screen.repo.value = 8;
  await screen.flow.confirm();
  expect(screen.flow.pending.value).toBeNull();
  expect(screen.calls).toHaveLength(0);
  screen.scope.stop();
});

test.each(['route', 'session', 'unmount'] as const)('%s invalidates an in-flight check and warning', async (change) => {
  const screen = setup();
  const response = deferred<RepoImportCompatibility>();
  respond(response.promise);
  const checking = screen.flow.check(item);
  if (change === 'route') { screen.repo.value = 8; screen.repo.value = 7; }
  else if (change === 'session') screen.session.value = '2:admin';
  else screen.scope.stop();
  response.resolve({ status: 'compatible', sourceVersion: '2', localVersion: '2' });
  await checking;
  expect(screen.calls).toHaveLength(0);
  expect(screen.flow.pending.value).toBeNull();
  screen.scope.stop();
});

test('navigation while a POST is pending does not update a later screen', async () => {
  const screen = setup();
  const importing = deferred<boolean>();
  screen.setStartResult(importing.promise);
  respond({ status: 'compatible', sourceVersion: '2', localVersion: '2' });
  const checking = screen.flow.check(item);
  await screen.startCalled;
  expect(screen.calls).toHaveLength(1);
  screen.repo.value = 8;
  screen.repo.value = 7;
  importing.resolve(true);
  await checking;
  expect(screen.started).toHaveLength(0);
  screen.scope.stop();
});

test('check failures block import and start failures retain the uncertain-outcome message', async () => {
  const screen = setup();
  api.defaults.adapter = async () => { throw { response: { data: { message: 'Repository unavailable.' } } }; };
  await screen.flow.check(item);
  expect(screen.calls).toHaveLength(0);
  expect(screen.flow.error.value).toBe('Repository unavailable. Import was not started.');
  respond({ status: 'compatible', sourceVersion: '2', localVersion: '2' });
  screen.setStartResult(Promise.reject(new Error('lost response')));
  await screen.flow.check(item);
  expect(screen.flow.error.value).toContain('Check import status before retrying');
  expect(screen.flow.busyId.value).toBeNull();
  screen.scope.stop();
});

const warningSource = await Bun.file(new URL('../src/components/RepoCompatibilityWarning.vue', import.meta.url)).text();
const warningTemplate = parse(warningSource).descriptor.template!.content;
const compiledWarning = compileTemplate({ source: warningTemplate, filename: 'RepoCompatibilityWarning.vue', id: 'warning' });
const warningDeps: Record<string, unknown> = {};
const warningCode = compiledWarning.code.replace(/import \{([^}]+)\} from "vue"/g, (_, names: string) => {
  for (const name of names.split(',')) {
    const [original, alias] = name.trim().split(/\s+as\s+/);
    warningDeps[alias ?? original!] = (Vue as Record<string, unknown>)[original!];
  }
  return '';
}).replace('export function render', 'function render');
const renderWarning = new Function(...Object.keys(warningDeps), `${warningCode}\nreturn render;`)(...Object.values(warningDeps));

test.each(['too_old', 'newer', 'unknown'] as const)('warning renders %s versions and accessible actions', (status) => {
  const events: string[] = [];
  const tree = renderWarning({ kind: 'game', name: 'Example',
    compatibility: { status, sourceVersion: status === 'unknown' ? null : '1.0', localVersion: '2.0' },
    emit: (event: string) => events.push(event) }, []);
  const nodes: any[] = [];
  function collect(node: any) {
    if (!node || typeof node !== 'object') return;
    nodes.push(node);
    if (Array.isArray(node.children)) node.children.forEach(collect);
  }
  collect(tree);
  const text = nodes.map(node => typeof node.children === 'string' ? node.children : '').join(' ');
  expect(text).toContain(status === 'too_old' ? 'older version' : status === 'newer' ? 'newer version' : 'could not be determined');
  expect(text).toContain(status === 'unknown' ? 'Unknown' : '1.0');
  expect(text).toContain('2.0');
  expect(tree.props['aria-labelledby']).toBe('compatibility-title');
  expect(tree.props['aria-describedby']).toBe('compatibility-description');
  const buttons = nodes.filter(node => node.type === 'button');
  expect(buttons.map(button => button.children)).toEqual(['Cancel', 'Import anyway']);
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  expect(events).toEqual(['cancel', 'confirm']);
});