import { afterEach, expect, test } from 'bun:test';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { createPinia, setActivePinia } from 'pinia';
import { api } from '../src/api/axios';
import { attachLibraryFile, detachLibraryFile, libraryFileIconUrl, listAttachedLibraryFiles, listLibraryFiles, type LibraryFileTarget } from '../src/api/library-files';
import { useAuthStore } from '../src/stores/auth';
import { formatBytes } from '../src/utils/format';

const source = await Bun.file(new URL('../src/components/LibraryFileAttachments.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'attachments', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');

function templateRender(source: string, bindings: any = {}) {
  const template = compileTemplate({ source, filename: 'Attachments.test.vue', id: 'attachments', compilerOptions: { bindingMetadata: bindings } });
  expect(template.errors).toEqual([]);
  const deps: Record<string, unknown> = {};
  const code = template.code.replace(/import \{([^}]+)\} from "vue"/g, (_, names: string) => {
    for (const name of names.split(',')) {
      const [original, alias] = name.trim().split(/\s+as\s+/);
      deps[alias ?? original!] = original === 'resolveComponent' ? (name: string) => name : (Vue as Record<string, unknown>)[original!];
    }
    return '';
  }).replace('export function render', 'function render');
  return new Function(...Object.keys(deps), `${code}\nreturn render;`)(...Object.values(deps));
}
const render = templateRender(descriptor.template!.content, compiled.bindings);
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
async function settle() { for (let i = 0; i < 12; i++) { await Promise.resolve(); await Vue.nextTick(); } }
const entry = { id: 1, name: 'LAN tools', description: '<script>plain text</script>', os: 'linux' as const, size: 12, createdAt: '2026-11-20T12:00:00.000Z', downloadUrl: '/api/v1/library-files/1/download' };
const other = { ...entry, id: 2, name: 'Other tools', downloadUrl: '/api/v1/library-files/2/download' };
const catalog = { items: [entry, other], meta: { page: 1, perPage: 10, total: 21, totalPages: 3 } };

function transport() {
  const requests: InternalAxiosRequestConfig[] = [];
  const controls = { respond: async (config: InternalAxiosRequestConfig): Promise<unknown> => {
    if (config.url === '/library-files') return catalog;
    if (config.method === 'put') return other;
    if (config.method === 'delete') return undefined;
    return { items: [entry] };
  } };
  const previous = api.defaults.adapter;
  api.defaults.adapter = async config => {
    requests.push(config);
    return { data: await controls.respond(config), status: 200, statusText: 'OK', headers: {}, config };
  };
  cleanups.push(() => { api.defaults.adapter = previous; });
  return { requests, controls };
}

// Real compiled setup/template, Pinia and API; only HTTP transport and lifecycle
// registration are supplied by the harness, as in library-files.test.ts.
function panel(options: { role?: string | null; editable?: boolean; disabled?: boolean; showDownloads?: boolean; target?: LibraryFileTarget; layout?: 'list' | 'grid' } = {}) {
  setActivePinia(createPinia());
  const auth = useAuthStore();
  const role = options.role === undefined ? 'admin' : options.role;
  auth.user = role ? { id: 1, email: 'test@example.test', displayName: null, role } : null;
  const network = transport();
  const props = Vue.reactive({
    target: options.target ?? { kind: 'game' as const, id: 'saved-game' },
    editable: options.editable ?? true,
    disabled: options.disabled ?? false,
    showDownloads: options.showDownloads ?? true,
    layout: options.layout ?? 'list',
  });
  const unmounted: (() => void)[] = [];
  const deps = {
    _defineComponent: Vue.defineComponent, computed: Vue.computed, ref: Vue.ref, watch: Vue.watch,
    onUnmounted: (fn: () => void) => unmounted.push(fn),
    useAuthStore, attachLibraryFile, detachLibraryFile, libraryFileIconUrl, listAttachedLibraryFiles, listLibraryFiles, formatBytes,
    FormField: {}, Pagination: {}, ArrowLeft: {}, ArrowRight: {}, Download: {}, Eye: {}, FileArchive: {}, Search: {},
  };
  const component = new Function(...Object.keys(deps), `${javascript}\nreturn component;`)(...Object.values(deps));
  const scope = Vue.effectScope();
  const state = scope.run(() => component.setup(props, { expose() {}, emit() {} }));
  let active = true;
  const unmount = () => { if (!active) return; active = false; for (const fn of unmounted) fn(); scope.stop(); };
  cleanups.push(unmount);
  return { ...network, state, props, auth, unmount, tree: () => render({}, [], props, Vue.proxyRefs(state), {}, {}) };
}
function nodes(tree: any): any[] {
  if (!tree || typeof tree !== 'object') return [];
  const children = Array.isArray(tree.children) ? tree.children : Object.values(tree.children ?? {}).flatMap(slot => typeof slot === 'function' ? slot() : []);
  return [tree, ...children.flatMap(nodes)];
}
function buttons(view: ReturnType<typeof panel>) { return nodes(view.tree()).filter(node => node.type === 'button'); }
function failure(message: string) { return new axios.AxiosError(message, undefined, undefined, undefined, { data: { message }, status: 409, statusText: 'Conflict', headers: {}, config: {} as InternalAxiosRequestConfig }); }

test.each([
  [{ kind: 'game', id: 'game/with spaces?' }, '/games/game%2Fwith%20spaces%3F/library-files'],
  [{ kind: 'server', id: 42 }, '/servers/42/library-files'],
] as const)('association API uses target-specific encoded paths: %j', async (target, path) => {
  const network = transport();
  const controller = new AbortController();
  expect(await listAttachedLibraryFiles(target, controller.signal)).toEqual({ items: [entry] });
  expect(await attachLibraryFile(target, 2)).toEqual(other);
  expect(await detachLibraryFile(target, 2)).toBeUndefined();
  expect(network.requests.map(request => [request.method, request.url])).toEqual([
    ['get', path], ['put', `${path}/2`], ['delete', `${path}/2`],
  ]);
  expect(network.requests[0]!.signal).toBe(controller.signal);
});

test.each([null, 'user', 'moderator', 'admin'])('read-only %s reader downloads without catalog or mutation traffic', async role => {
  const view = panel({ role, editable: false }); await settle();
  const tree = nodes(view.tree());
  expect(tree.find(node => node.type === 'a')?.props).toMatchObject({ href: entry.downloadUrl, download: '', 'aria-label': 'Download LAN tools' });
  expect(tree.filter(node => node.type === 'button')).toEqual([]);
  expect(tree.some(node => node.type === 'script')).toBe(false);
  await view.state.mutate(other, 'attach'); await view.state.mutate(entry, 'detach');
  expect(view.requests.map(request => request.url)).toEqual(['/games/saved-game/library-files']);
});

test('non-distribution files display names and descriptions without a download link', async () => {
  const view = panel({ role: 'moderator', editable: false, showDownloads: false, target: { kind: 'server', id: 7 } });
  await settle();
  view.state.attached.value = [{ ...entry, downloadUrl: undefined, notForDistribution: true }];
  const tree = nodes(view.tree());
  expect(tree.some(node => node.type === 'a')).toBe(false);
  expect(tree.some(node => node.type === 'p' && node.children === entry.name)).toBe(true);
  expect(tree.some(node => node.type === 'p' && node.children === entry.description)).toBe(true);
  expect(tree.some(node => node.type === 'span' && node.children === 'Not for Distribution')).toBe(true);
});

test('server grid links admins to archive browsing and uses the library preview with a fallback', async () => {
  const view = panel({ role: 'admin', editable: false, layout: 'grid', target: { kind: 'server', id: 7 } });
  await settle();
  let tree = nodes(view.tree());
  expect(tree.find(node => node.props?.['aria-label'] === 'Browse LAN tools')?.props.to).toEqual({
    name: 'file-view', params: { id: 1 }, query: { server: '7' },
  });
  const image = tree.find(node => node.type === 'img');
  expect(image?.props.src).toBe(libraryFileIconUrl(1));
  image.props.onError();
  tree = nodes(view.tree());
  expect(tree.some(node => node.type === 'img')).toBe(false);
  expect(tree.find(node => node.type === 'ul')?.props.class).toContain('sm:grid-cols-2');
});

test('server grid does not expose browse, previews or downloads for metadata-only attachments', async () => {
  const view = panel({ role: 'moderator', editable: false, showDownloads: false, layout: 'grid', target: { kind: 'server', id: 7 } });
  await settle();
  view.state.attached.value = [{ ...entry, downloadUrl: undefined, notForDistribution: true }];
  const tree = nodes(view.tree());
  expect(tree.some(node => node.props?.['aria-label'] === 'Browse LAN tools')).toBe(false);
  expect(tree.some(node => node.type === 'a' || node.type === 'img')).toBe(false);
});

test('editable server attachments transfer selected files between responsive lists', async () => {
  const server = panel({ target: { kind: 'server', id: 7 } });
  await settle();
  const columns = nodes(server.tree()).find(node => node.type === 'div' && node.props?.class?.includes('lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'));
  expect(columns).toBeDefined();
  expect(nodes(columns).some(node => node.type === 'h3' && node.children === 'Attached files')).toBe(true);
  expect(nodes(columns).some(node => node.type === 'h3' && node.children === 'File library')).toBe(true);
  expect(nodes(server.tree()).some(node => node.type === 'input' && node.props?.['aria-label'] === 'Search library files')).toBe(true);
  expect(nodes(server.tree()).some(node => node.type === 'input' && node.props?.['aria-label'] === 'Search attached files')).toBe(true);
  expect(buttons(server).find(node => node.props?.['aria-label'] === 'Attach selected files (0)')?.props.disabled).toBe(true);
  server.state.toggleAvailable(other);
  await buttons(server).find(node => node.props?.['aria-label'] === 'Attach selected files (1)').props.onClick();
  await settle();
  expect(server.requests.at(-1)).toMatchObject({ method: 'put', url: '/servers/7/library-files/2' });
  server.state.toggleAttached(other);
  await buttons(server).find(node => node.props?.['aria-label'] === 'Detach selected files (1)').props.onClick();
  await settle();
  expect(server.requests.at(-1)).toMatchObject({ method: 'delete', url: '/servers/7/library-files/2' });

  const game = panel();
  const readOnlyServer = panel({ editable: false, target: { kind: 'server', id: 7 } });
  await settle();
  expect(nodes(game.tree()).some(node => node.props?.class?.includes('lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'))).toBe(false);
  expect(nodes(readOnlyServer.tree()).some(node => node.props?.class?.includes('lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'))).toBe(false);
});

test('server search fields filter independently and preserve selections', async () => {
  const view = panel({ target: { kind: 'server', id: 7 } });
  await settle();
  view.state.toggleAttached(entry);
  view.state.search.value = ' Other ';
  await settle();
  expect(view.state.matchingAttached.value).toEqual([entry]);
  expect(view.state.selectedAttached.value).toEqual([entry]);
  expect(view.requests.at(-1)?.params.search).toBe('Other');
  const requestCount = view.requests.length;
  view.state.attachedSearch.value = ' Other ';
  await settle();
  expect(view.state.matchingAttached.value).toEqual([]);
  expect(view.requests).toHaveLength(requestCount);
  expect(view.state.selectedAttached.value).toEqual([entry]);
  view.state.attachedSearch.value = ' LAN ';
  await settle();
  expect(view.state.matchingAttached.value).toEqual([entry]);
});

test('server transfers multiple selections and retains failures for retry', async () => {
  const view = panel({ target: { kind: 'server', id: 7 } });
  await settle();
  const third = { ...other, id: 3, name: 'Third file' };
  view.state.catalog.value = [other, third];
  view.state.toggleAvailable(other);
  view.state.toggleAvailable(third);
  view.controls.respond = async config => {
    if (config.method === 'put' && config.url?.endsWith('/3')) throw failure('Transfer failed');
    return other;
  };
  await view.state.transferSelected('attach');
  expect(view.requests.filter(request => request.method === 'put').map(request => request.url)).toEqual([
    '/servers/7/library-files/2', '/servers/7/library-files/3',
  ]);
  expect(view.state.selectedAvailable.value).toEqual([third]);
  expect(view.state.attached.value).toEqual([entry, other]);
  expect(view.state.mutationError.value).toBe('Transfer failed');
  expect(view.state.transferring.value).toBe(false);
});

test('server library hides attached files and restores them after detaching', async () => {
  const view = panel({ target: { kind: 'server', id: 7 } });
  await settle();
  expect(view.state.availableCatalog.value.map((file: { id: number }) => file.id)).toEqual([2]);
  await view.state.mutate(other, 'attach');
  await settle();
  expect(view.state.availableCatalog.value).toEqual([]);
  expect(nodes(view.tree()).some(node => node.type === 'p' && node.children === 'No unattached files on this page.')).toBe(true);
  expect(nodes(view.tree()).some(node => node.type === 'fieldset' && node.children)).toBe(true);
  await view.state.mutate(other, 'detach');
  await settle();
  expect(view.state.availableCatalog.value.map((file: { id: number }) => file.id)).toEqual([2]);

  const game = panel();
  await settle();
  expect(game.state.availableCatalog.value.map((file: { id: number }) => file.id)).toEqual([1, 2]);
});

test.each([null, 'user', 'moderator'])('editable flag never grants %s management access', async role => {
  const view = panel({ role }); await settle();
  await view.state.mutate(other, 'attach');
  expect(buttons(view)).toEqual([]);
  expect(view.requests).toHaveLength(1);
});

test('admin picker searches trimmed terms, resets pagination and persists attach/detach immediately without form Save', async () => {
  const view = panel(); await settle();
  expect(view.requests.find(request => request.url === '/library-files')?.params).toEqual({ page: 1, perPage: 10, search: undefined });
  view.state.page.value = 3; await settle();
  expect(view.requests.at(-1)?.params.page).toBe(3);
  view.state.search.value = ' tools '; await settle();
  expect(view.requests.at(-1)?.params).toEqual({ page: 1, perPage: 10, search: 'tools' });
  const attach = buttons(view).find(node => node.props?.['aria-label'] === 'Attach Other tools');
  expect(attach).toBeDefined();
  await attach.props.onClick(); await settle();
  expect(view.requests.at(-1)).toMatchObject({ method: 'put', url: '/games/saved-game/library-files/2' });
  expect(view.state.attached.value).toEqual([entry, other]);
  expect(buttons(view).some(node => node.props?.['aria-label'] === 'Attach Other tools')).toBe(false);
  await buttons(view).find(node => node.props?.['aria-label'] === 'Detach Other tools').props.onClick();
  expect(view.requests.at(-1)).toMatchObject({ method: 'delete', url: '/games/saved-game/library-files/2' });
  expect(view.state.attached.value).toEqual([entry]);
  expect(view.requests.some(request => request.method === 'post' || request.method === 'patch')).toBe(false);
});

test('disabled, busy and duplicate actions cannot dispatch competing mutations', async () => {
  const view = panel({ disabled: true }); await settle();
  expect(buttons(view).every(node => node.props.disabled)).toBe(true);
  await view.state.mutate(other, 'attach');
  view.props.disabled = false;
  await view.state.mutate(entry, 'attach'); await view.state.mutate(other, 'detach');
  expect(view.requests.every(request => request.method === 'get')).toBe(true);
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = () => pending.promise;
  const attaching = view.state.mutate(other, 'attach'); await settle();
  expect(buttons(view).every(node => node.props.disabled)).toBe(true);
  await view.state.mutate(other, 'attach'); await view.state.mutate(entry, 'detach');
  expect(view.requests.filter(request => request.method === 'put')).toHaveLength(1);
  pending.resolve(other); await attaching;
  expect(view.state.busy.value).toBeNull();
});

test('association read errors block mutations, retry recovers, and failed mutation preserves attachments', async () => {
  const view = panel(); await settle();
  view.controls.respond = async () => { throw failure('Cannot read attachments'); };
  await view.state.loadAttached();
  expect(view.state.error.value).toBe('Cannot read attachments');
  await view.state.mutate(other, 'attach');
  expect(view.requests.every(request => request.method === 'get')).toBe(true);
  view.controls.respond = async () => ({ items: [entry] });
  await buttons(view).find(node => node.children === 'Retry').props.onClick();
  expect(view.state.error.value).toBe('');
  view.controls.respond = async () => { throw failure('Attachment changed elsewhere'); };
  await view.state.mutate(entry, 'detach');
  expect(view.state.attached.value).toEqual([entry]);
  expect(view.state.mutationError.value).toBe('Attachment changed elsewhere');
  expect(view.state.busy.value).toBeNull();
});

test('catalog errors are retryable without losing attached downloads', async () => {
  const view = panel(); await settle();
  view.controls.respond = async () => { throw failure('Catalog unavailable'); };
  view.state.search.value = 'unavailable'; await settle();
  expect(view.state.catalogError.value).toBe('Catalog unavailable');
  expect(nodes(view.tree()).some(node => node.type === 'a' && node.props.href === entry.downloadUrl)).toBe(true);
  view.controls.respond = async () => catalog;
  buttons(view).find(node => node.children === 'Retry').props.onClick(); await settle();
  expect(view.state.catalog.value).toEqual(catalog.items);
  expect(view.state.catalogError.value).toBe('');
});

test('revoking admin access aborts catalog and rechecks authorization at mutation time', async () => {
  const view = panel(); await settle();
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = () => pending.promise;
  view.state.search.value = 'pending';
  const signal = view.requests.at(-1)!.signal!;
  view.auth.user = null;
  expect(signal.aborted).toBe(true);
  await view.state.mutate(entry, 'detach');
  pending.resolve(catalog); await settle();
  expect(view.state.catalog.value).toEqual([]);
  expect(buttons(view)).toEqual([]);
  expect(view.requests.every(request => request.method === 'get')).toBe(true);
});

test('search cancellation ignores out-of-order catalog results', async () => {
  const view = panel(); await settle();
  const old = Promise.withResolvers<unknown>();
  view.controls.respond = () => old.promise;
  view.state.search.value = 'old';
  const signal = view.requests.at(-1)!.signal!;
  view.controls.respond = async () => ({ ...catalog, items: [other] });
  view.state.search.value = 'new'; await settle();
  expect(signal.aborted).toBe(true);
  old.resolve(catalog); await settle();
  expect(view.state.catalog.value).toEqual([other]);
  expect(view.state.catalogLoading.value).toBe(false);
});

test.each(['resolve', 'reject'] as const)('target change isolates late mutation %s and cancels old reads', async outcome => {
  const view = panel(); await settle();
  const mutation = Promise.withResolvers<unknown>();
  const read = Promise.withResolvers<unknown>();
  view.controls.respond = config => config.method === 'put' ? mutation.promise : read.promise;
  const saving = view.state.mutate(other, 'attach');
  void view.state.loadAttached();
  view.state.search.value = 'old target';
  const oldReads = view.requests.filter(request => request.signal && !request.signal.aborted).slice(-2);
  view.controls.respond = async config => config.url === '/library-files' ? { ...catalog, items: [] } : { items: [] };
  view.props.target = { kind: 'server', id: 9 }; await settle();
  expect(oldReads.every(request => request.signal?.aborted)).toBe(true);
  expect(view.requests.some(request => request.url === '/servers/9/library-files')).toBe(true);
  expect(view.state.search.value).toBe('');
  expect(view.state.page.value).toBe(1);
  if (outcome === 'resolve') mutation.resolve(other); else mutation.reject(failure('Old target failed'));
  read.resolve({ ...catalog, items: [entry] }); await saving; await settle();
  expect(view.state.attached.value).toEqual([]);
  expect(view.state.catalog.value).toEqual([]);
  expect(view.state.mutationError.value).toBe('');
  expect(view.state.busy.value).toBeNull();
});

test('unmount cancels attached/catalog reads and ignores late mutation completion', async () => {
  const view = panel(); await settle();
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = () => pending.promise;
  const saving = view.state.mutate(other, 'attach');
  void view.state.loadAttached(); view.state.search.value = 'pending';
  const reads = view.requests.slice(-2);
  view.unmount();
  expect(reads.every(request => request.signal?.aborted)).toBe(true);
  pending.resolve(other); await saving; await settle();
  expect(view.state.attached.value).toEqual([entry]);
  expect(view.state.mutationError.value).toBe('');
});

test('management and real pagination controls are non-submit buttons inside parent forms', async () => {
  const view = panel(); await settle();
  expect(buttons(view).length).toBeGreaterThan(0);
  expect(buttons(view).every(node => node.props.type === 'button')).toBe(true);
  const paginationSource = await Bun.file(new URL('../src/components/Pagination.vue', import.meta.url)).text();
  const pagination = templateRender(parse(paginationSource).descriptor.template!.content, { emit: 'setup-const' });
  const emitted: unknown[] = [];
  const tree = pagination({ totalPages: 3, currentPage: 1 }, [], {}, { emit: (...args: unknown[]) => emitted.push(args) }, {}, {});
  const pages = nodes(tree).filter(node => node.type === 'button');
  expect(pages).toHaveLength(3);
  expect(pages.every(node => node.props.type === 'button')).toBe(true);
  pages[1]!.props.onClick();
  expect(emitted).toEqual([['pageChange', 2]]);
  const search = nodes(view.tree()).find(node => node.props?.name === 'libraryFileSearch');
  let prevented = false;
  search.props.onKeydown({ key: 'Enter', preventDefault() { prevented = true; } });
  expect(prevented).toBe(true);
});

// Compile the actual parent attachment invocation rather than reproducing its
// guards in test logic. Unrelated parent widgets need not be mounted here.
async function integration(path: string, context: Record<string, unknown>) {
  const parent = await Bun.file(new URL(path, import.meta.url)).text();
  const invocation = parent.match(/<LibraryFileAttachments\b[\s\S]*?\/>/)?.[0];
  expect(invocation).toBeDefined();
  const render = templateRender(invocation!);
  return nodes(render(context, [], {}, {}, {}, {})).find(node => node.type === 'LibraryFileAttachments');
}

test('game form attaches only to saved games; detail stays readonly and rejects stale route data', async () => {
  const form = '../src/components/GameForm.vue';
  const context = { game: null, submitting: false, archiveUploading: false, imageUploading: {} };
  expect(await integration(form, context)).toBeUndefined();
  const saved = await integration(form, { ...context, game: { id: 'saved' } });
  expect(saved?.props).toMatchObject({ target: { kind: 'game', id: 'saved' }, editable: '', disabled: false });
  expect((await integration(form, { ...context, game: { id: 'saved' }, submitting: true }))?.props.disabled).toBe(true);
  const detail = '../src/views/GameDetailView.vue';
  expect(await integration(detail, { game: { id: 'old' }, route: { params: { id: 'new' } } })).toBeUndefined();
  const readonly = await integration(detail, { game: { id: 'saved' }, route: { params: { id: 'saved' } } });
  expect(readonly?.props.target).toEqual({ kind: 'game', id: 'saved' });
  expect(readonly?.props.editable).toBeUndefined();
});

test('server form requires the loaded saved route target; detail remains readonly', async () => {
  const form = '../src/views/ServerFormView.vue';
  const context = { isEdit: true, loading: false, store: { current: { id: 7 } }, parseServerId: () => 7, routeGeneration: 1, fileActionsBusy: false, archiveUploading: false };
  for (const patch of [{ isEdit: false }, { loading: true }, { store: { current: null } }, { parseServerId: () => 8 }]) {
    expect(await integration(form, { ...context, ...patch })).toBeUndefined();
  }
  expect((await integration(form, context))?.props).toMatchObject({ target: { kind: 'server', id: 7 }, editable: '', disabled: false });
  expect((await integration(form, { ...context, fileActionsBusy: true }))?.props.disabled).toBe(true);
  const detail = '../src/views/ServerDetailView.vue';
  expect(await integration(detail, { server: { id: 7 }, parseId: () => 8, isAdmin: false })).toBeUndefined();
  for (const isAdmin of [false, true]) {
    const readonly = await integration(detail, { server: { id: 7 }, parseId: () => 7, isAdmin });
    expect(readonly?.props).toMatchObject({ target: { kind: 'server', id: 7 }, 'show-downloads': isAdmin, layout: 'grid' });
    expect(readonly?.props.editable).toBeUndefined();
  }
});
