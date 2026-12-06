import { afterEach, expect, test } from 'bun:test';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import { RouterLink } from 'vue-router';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { createPinia, setActivePinia } from 'pinia';
import { api } from '../src/api/axios';
import {
  browseLibraryFile, deleteLibraryFile, deleteUnlinkedLibraryFiles, getLibraryFile, getUnlinkedLibraryFileCount, importLibraryFile, libraryFileIconUrl, libraryFileOSLabels, libraryFileOSOptions, listLibraryFileFilterOptions,
  listLibraryFiles, updateLibraryFile, uploadLibraryFile,
} from '../src/api/library-files';
import { useAuthStore } from '../src/stores/auth';
import { parseLibraryFolderId, useLibraryFoldersStore } from '../src/stores/library-folders';
import { formatBytes, formatDate } from '../src/utils/format';

async function compileView(filename: string) {
  const source = await Bun.file(new URL(`../src/views/${filename}`, import.meta.url)).text();
  const { descriptor } = parse(source);
  const compiled = compileScript(descriptor, { id: filename, genDefaultAs: 'component' });
  const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
    .replace(/^import [\s\S]*? from ['"][^'"\n]+['"];?[ \t]*$/gm, '');
  const template = compileTemplate({ source: descriptor.template!.content, filename, id: filename, compilerOptions: { bindingMetadata: compiled.bindings } });
  const renderDeps: Record<string, unknown> = {};
  const renderCode = template.code.replace(/import \{([^}]+)\} from "vue"/g, (_, names: string) => {
    for (const name of names.split(',')) {
      const [original, alias] = name.trim().split(/\s+as\s+/);
      renderDeps[alias ?? original!] = (Vue as Record<string, unknown>)[original!];
    }
    return '';
  }).replace('export function render', 'function render');
  const render = new Function(...Object.keys(renderDeps), `${renderCode}\nreturn render;`)(...Object.values(renderDeps));
  return { javascript, render };
}
const libraryView = await compileView('FileLibraryView.vue');
const formView = await compileView('FileLibraryFormView.vue');
const archiveView = await compileView('FileLibraryArchiveView.vue');
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
async function settle() { for (let i = 0; i < 12; i++) { await Promise.resolve(); await Vue.nextTick(); } }
const entry = { id: 1, folderId: null, notForDistribution: false, name: 'LAN tools', description: '<script>not markup</script>', os: 'linux', size: 12, sha1: '0123456789abcdef0123456789abcdef01234567', createdAt: '2026-11-20T12:00:00.000Z', downloadUrl: '/api/v1/library-files/1/download' };
const result = { items: [entry], meta: { page: 1, perPage: 20, total: 1, totalPages: 1 } };
const filterOptions = { games: [{ id: 'game-1', name: 'OpenTTD' }], servers: [{ id: 4, name: 'LAN Server' }] };
const folderItems = [{ id: 11, name: 'Server tools', parentId: null }, { id: 12, name: 'Maps', parentId: 11 }];
const CopyDownloadLink = {};

// Compile the real setup/template, use real Pinia and API functions, and replace
// only network transport, lifecycle scheduling and non-rendered child views.
function page(role: string | null = 'admin', name = 'file-library') {
  setActivePinia(createPinia());
  const auth = useAuthStore();
  const folders = useLibraryFoldersStore();
  auth.user = role ? { id: 1, email: 'test@example.test', displayName: null, role } : null;
  const requests: InternalAxiosRequestConfig[] = [];
  const controls = { respond: async (config: InternalAxiosRequestConfig): Promise<unknown> => {
    if (config.url === '/library-files/filter-options') return filterOptions;
    if (config.url === '/library-files/unlinked/count') return { count: 2 };
    if (config.url === '/library-files/folders') return { items: folderItems };
    if (config.url === '/library-files/1') return entry;
    if (config.url === '/library-files/1/contents') return {
      file: entry,
      contents: { path: '', items: [{ name: 'maps & mods', kind: 'folder' }], skipped: 0, meta: result.meta },
    };
    return result;
  } };
  const previous = api.defaults.adapter;
  api.defaults.adapter = async config => {
    requests.push(config);
    return { data: await controls.respond(config), status: 200, statusText: 'OK', headers: {}, config };
  };
  cleanups.push(() => { api.defaults.adapter = previous; });
  const mounted: (() => void)[] = []; const unmounted: (() => void)[] = [];
  const timers = new Map<number, () => void>(); let nextTimer = 0;
  const route = Vue.reactive({
    name,
    params: { id: name === 'file-edit' || name === 'file-view' ? '1' : undefined as string | undefined },
    query: {} as { folder?: string; path?: string; page?: string; server?: string },
  });
  const navigations: unknown[] = [];
  const deps = {
    _defineComponent: Vue.defineComponent, computed: Vue.computed, nextTick: Vue.nextTick, reactive: Vue.reactive, ref: Vue.ref, watch: Vue.watch,
    onMounted: (fn: () => void) => mounted.push(fn), onUnmounted: (fn: () => void) => unmounted.push(fn),
    setTimeout: (fn: () => void) => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout: (id: number) => timers.delete(id),
    axios, useAuthStore, useLibraryFoldersStore, parseLibraryFolderId, listLibraryFiles, getLibraryFile, browseLibraryFile, listLibraryFileFilterOptions,
    deleteUnlinkedLibraryFiles, getUnlinkedLibraryFileCount, libraryFileIconUrl, libraryFileOSOptions, libraryFileOSLabels, updateLibraryFile, uploadLibraryFile, importLibraryFile, deleteLibraryFile, formatBytes, formatDate,
    useRoute: () => route, useRouter: () => ({ push: async (to: unknown) => { navigations.push(to); } }),
    CopyDownloadLink, PageLayout: {}, FormField: {}, Pagination: {}, RouterLink,
    Download: {}, Eye: {}, FileArchive: {}, Folder: {}, FolderOpen: {}, FolderPlus: {}, Gamepad2: {}, Layers: {}, Link: {}, Pencil: {}, Server: {}, Trash2: {}, Upload: {},
    ArrowLeft: {}, ChevronLeft: {}, ChevronRight: {}, File: {},
  };
  const { javascript, render } = name === 'file-library' ? libraryView : name === 'file-view' ? archiveView : formView;
  const component = new Function(...Object.keys(deps), `${javascript}\nreturn component;`)(...Object.values(deps));
  const scope = Vue.effectScope();
  const state = scope.run(() => component.setup({}, { expose() {} }));
  for (const fn of mounted) fn();
  let active = true;
  const unmount = () => { if (!active) return; active = false; for (const fn of unmounted) fn(); scope.stop(); };
  cleanups.push(unmount);
  return { state, requests, controls, unmount, route, navigations, folders,
    flushTimers() { const pending = [...timers.values()]; timers.clear(); for (const fn of pending) fn(); },
    tree() { return render({}, [], {}, Vue.proxyRefs(state), {}, {}); },
  };
}

function nodes(tree: any): any[] {
  if (!tree || typeof tree !== 'object') return [];
  const children = Array.isArray(tree.children) ? tree.children : Object.values(tree.children ?? {}).flatMap(slot => typeof slot === 'function' ? slot() : []);
  return [tree, ...children.flatMap(nodes)];
}
function draft(state: any) {
  Object.assign(state.draft, { name: ' Tools ', description: ' Downloads ', os: 'any' });
  state.file.value = new File(['zip bytes'], 'Tools.ZIP');
}

test('File Library is a public navigation destination', async () => {
  const navigation = await Bun.file(new URL('../src/config/navigation.ts', import.meta.url)).text();
  const route = navigation.split('\n').find(line => line.includes("path: '/files'"));
  expect(route).toContain('FileLibraryView.vue');
  expect(route).toContain('nav: true');
  expect(route).not.toMatch(/requiresAuth|requiresAdmin|adminOnly|roles:/);
});

test.each([null, 'user', 'moderator'])('public %s reader gets direct download links and no upload controls', async role => {
  const view = page(role); await settle();
  expect(view.requests[0]?.params).toEqual({ page: 1, perPage: 20, search: undefined, os: undefined, gameId: undefined, serverId: undefined, folderId: undefined });
  expect(view.state.files.value).toEqual([entry]);
  const tree = nodes(view.tree());
  expect(tree.find(node => node.type === 'a')?.props.href).toBe(entry.downloadUrl);
  expect(tree.find(node => node.type === CopyDownloadLink)?.props).toMatchObject({
    'download-url': entry.downloadUrl, name: entry.name,
  });
  expect(tree.find(node => node.props?.to?.name === 'file-view')?.props.to.params.id).toBe(entry.id);
  expect(tree.find(node => node.props?.to?.name === 'file-create')).toBeUndefined();
  expect(tree.find(node => node.props?.to?.name === 'file-import')).toBeUndefined();
  expect(tree.find(node => node.props?.['aria-label'] === 'Remove unused files')).toBeUndefined();
  expect(tree.find(node => node.props?.['aria-label'] === `Edit ${entry.name}`)).toBeUndefined();
});

test('admin import, upload and edit actions link to dedicated pages', async () => {
  const view = page(); await settle();
  const links = nodes(view.tree()).filter(node => node.type === RouterLink).map(node => node.props.to);
  expect(links).toEqual([
    { name: 'file-import' }, { name: 'file-create' },
    { name: 'file-view', params: { id: entry.id } }, { name: 'file-edit', params: { id: entry.id } },
  ]);
});

test('ZIP preview is the file icon while Used by rows retain game artwork', async () => {
  const view = page(null);
  view.controls.respond = async () => ({
    ...result,
    items: [{
      ...entry,
      usage: {
        games: [{ id: 'game-1', name: 'OpenTTD', icon: '/uploads/openttd.png' }],
        servers: [{ id: 4, name: 'LAN Server', icon: '/uploads/openttd.png' }],
      },
    }],
  });
  await view.state.loadFiles();
  const tree = nodes(view.tree());
  expect(tree.find(node => node.type === 'li')?.props.class).toContain('sm:grid-cols-[minmax(0,1fr)_18rem]');
  const targets = tree.filter(node => node.type === RouterLink && ['game-detail', 'server-detail'].includes(node.props.to.name));
  expect(targets.map(target => target.props.to)).toEqual([
    { name: 'game-detail', params: { id: 'game-1' } },
    { name: 'server-detail', params: { id: 4 } },
  ]);
  const images = tree.filter(node => node.type === 'img');
  expect(images.map(image => image.props.src)).toEqual([
    `/api/v1/library-files/${entry.id}/icon`, '/uploads/openttd.png', '/uploads/openttd.png',
  ]);
  images[0]?.props.onError();
  expect(nodes(view.tree()).filter(node => node.type === 'img').map(image => image.props.src)).toEqual([
    '/uploads/openttd.png', '/uploads/openttd.png',
  ]);
});

test('admins can remove unused files after confirmation and refresh the library', async () => {
  const view = page('admin'); await settle();
  const button = nodes(view.tree()).find(node => node.props?.['aria-label'] === 'Remove unused files');
  expect(button).toBeDefined();
  expect(view.state.unlinkedCount.value).toBe(2);
  const modal = { opened: false, closed: false, showModal() { this.opened = true; }, close() { this.closed = true; } };
  view.state.unlinkedDeleteDialog.value = modal as unknown as HTMLDialogElement;
  view.controls.respond = async config => config.url === '/library-files/unlinked'
    ? { deleted: 2 }
    : config.url === '/library-files/unlinked/count' ? { count: 0 } : result;

  await button.props.onClick();
  expect(modal.opened).toBe(true);
  expect(nodes(view.tree()).some(node => node.type === 'dialog')).toBe(true);
  expect(view.requests.some(request => request.url === '/library-files/unlinked')).toBe(false);

  const confirmButton = nodes(view.tree()).find(node => node.props?.['aria-label'] === 'Confirm removal of unused files');
  expect(confirmButton).toBeDefined();
  await confirmButton.props.onClick();
  expect(view.requests.find(request => request.url === '/library-files/unlinked')?.method).toBe('delete');
  expect(modal.closed).toBe(true);
  expect(view.state.unlinkedDeleteMessage.value).toBe('Removed 2 unused files.');
  expect(view.state.unlinkedCount.value).toBe(0);
  expect(view.requests.filter(request => request.url === '/library-files').length).toBe(2);
});

test('an admin can edit details without reuploading, or replace the ZIP without resending unchanged details', async () => {
  const view = page('admin', 'file-edit'); await settle();
  expect(view.requests[0]?.url).toBe('/library-files/1');
  expect(view.state.draft).toEqual({ name: entry.name, description: entry.description, os: entry.os });
  expect(view.state.hasChanges.value).toBe(false);
  view.state.draft.name = ' New name ';
  await view.state.submitUpload();
  const details = view.requests.find(request => request.method === 'patch')!;
  expect(details.url).toBe('/library-files/1');
  expect([...details.data.entries()]).toEqual([['name', 'New name']]);
  expect(view.navigations).toEqual([{ name: 'file-library' }]);

  const replaceView = page('admin', 'file-edit'); await settle();
  replaceView.state.file.value = new File(['new bytes'], 'new.zip');
  await replaceView.state.submitUpload();
  const replacement = replaceView.requests.find(request => request.method === 'patch')!;
  expect([...replacement.data.keys()]).toEqual(['file']);
  expect(replacement.data.get('file').name).toBe('new.zip');
});

test('filters combine the selected game, server and OS with trimmed search and reset pagination', async () => {
  const view = page(); await settle();
  expect(view.state.gameOptions.value[1]).toEqual({ value: 'game-1', label: 'OpenTTD' });
  expect(view.state.serverOptions.value[1]).toEqual({ value: '4', label: 'LAN Server (#4)' });
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = () => pending.promise;
  view.state.changePage(3);
  const oldSignal = view.requests.at(-1)!.signal!;
  view.state.search.value = ' tools ';
  view.state.osFilter.value = 'linux';
  view.state.gameFilter.value = 'game-1';
  view.state.serverFilter.value = '4';
  expect(oldSignal.aborted).toBe(true);
  pending.resolve({ items: [{ ...entry, name: 'Stale result' }], meta: { ...result.meta, page: 3 } });
  await settle();
  expect(view.state.files.value).toEqual([entry]);
  expect(view.state.currentPage.value).toBe(1);
  view.controls.respond = async () => ({ ...result, items: [] });
  view.flushTimers(); await settle();
  expect(view.requests.at(-1)?.params).toEqual({ page: 1, perPage: 20, search: 'tools', os: 'linux', gameId: 'game-1', serverId: 4, folderId: undefined });
  expect(view.state.files.value).toEqual([]);
  expect(view.state.loading.value).toBe(false);
  view.state.clearFilters();
  view.flushTimers(); await settle();
  expect(view.requests.at(-1)?.params).toEqual(view.requests[0]?.params);
});

test('required upload fields and ZIP extension are validated without network traffic', async () => {
  const view = page('admin', 'file-create'); await settle();
  await view.state.submitUpload();
  for (const value of Object.values(view.state.fieldErrors)) expect(value).not.toBe('');
  draft(view.state); view.state.file.value = new File(['text'], 'not-a-zip.txt');
  await view.state.submitUpload();
  expect(view.state.fieldErrors.file).toContain('.zip');
  expect(view.requests.filter(request => request.method === 'post')).toHaveLength(0);
});

test('multipart upload trims metadata, has no client timeout and waits for confirmation at 100 percent', async () => {
  const view = page('admin', 'file-create'); await settle(); draft(view.state);
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = config => config.method === 'post' ? pending.promise : Promise.resolve(result);
  const saving = view.state.submitUpload();
  await settle();
  await view.state.submitUpload();
  const posts = view.requests.filter(request => request.method === 'post');
  expect(posts).toHaveLength(1);
  const config = posts[0]!;
  expect(config.timeout).toBe(0);
  expect(config.data).toBeInstanceOf(FormData);
  expect(config.data.get('name')).toBe('Tools');
  expect(config.data.get('description')).toBe('Downloads');
  expect(config.data.get('os')).toBe('any');
  expect(config.data.get('file').name).toBe('Tools.ZIP');
  config.onUploadProgress!({ loaded: 9, total: 9, bytes: 9, lengthComputable: true });
  expect(view.state.progress.value).toBe(100);
  expect(view.state.uploading.value).toBe(true);
  expect(view.navigations).toEqual([]);
  pending.resolve(entry); await saving; await settle();
  expect(view.state.uploading.value).toBe(false);
  expect(view.navigations).toEqual([{ name: 'file-library' }]);
});

test('failed uploads retain the draft and warn about uncertain persistence', async () => {
  const view = page('admin', 'file-create'); await settle(); draft(view.state);
  view.controls.respond = async config => {
    if (config.method === 'post') throw new axios.AxiosError('Lost response');
    return result;
  };
  await view.state.submitUpload(); await settle();
  expect(view.state.draft.name).toBe(' Tools ');
  expect(view.state.file.value.name).toBe('Tools.ZIP');
  expect(view.state.uploadError.value).toContain('may already have been saved');
  expect(view.state.uploadError.value).toContain('Check the library');
  expect(view.navigations).toEqual([]);
});

test('leaving the form aborts a pending upload and ignores its completion', async () => {
  const view = page('admin', 'file-create'); await settle(); draft(view.state);
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = () => pending.promise;
  const saving = view.state.submitUpload(); await settle();
  const signal = view.requests.at(-1)?.signal;
  view.unmount();
  expect(signal?.aborted).toBe(true);
  pending.resolve(result); await saving; await settle();
  expect(view.state.draft.name).toBe(' Tools ');
  expect(view.navigations).toEqual([]);
});

test('switching edit URLs aborts the old load and fills the form for the new file', async () => {
  const view = page('admin', 'file-edit');
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = config => config.url === '/library-files/1'
    ? pending.promise
    : Promise.resolve({ ...entry, id: 2, name: 'Other tools' });
  view.route.params.id = '2';
  await settle();
  expect(view.requests[0]?.signal?.aborted).toBe(true);
  expect(view.requests.at(-1)?.url).toBe('/library-files/2');
  pending.resolve(entry);
  await settle();
  expect(view.state.draft.name).toBe('Other tools');
});

test('folder browsing uses server-side paging and shows the full path to a subfolder', async () => {
  const view = page(); await settle();
  const folder = '12';
  view.controls.respond = async config => ({
    items: [{ ...entry, folderId: 12 }],
    meta: { page: config.params.page, perPage: 20, total: 21, totalPages: 2 },
  });
  view.route.query.folder = folder;
  view.state.osFilter.value = 'linux';
  view.flushTimers(); await settle();
  view.state.changePage(2); await settle();
  const requests = view.requests.slice(-2);
  expect(requests.map(request => request.params.page)).toEqual([1, 2]);
  expect(requests.every(request => request.params.os === 'linux' && request.params.folderId === 12)).toBe(true);
  expect(view.state.files.value).toEqual([{ ...entry, folderId: 12 }]);
  expect(view.state.total.value).toBe(21);
  expect(view.state.createLocation.value).toEqual({ name: 'file-create', query: { folder } });
  const selected = nodes(view.tree()).find(node => node.props?.['aria-current'] === 'true');
  expect(selected?.props.title).toBe('Server tools / Maps');
});

test('creating a subfolder passes the selected parent and opens the saved child', async () => {
  const view = page(); await settle();
  view.route.query.folder = '11';
  await Vue.nextTick();
  await view.state.openFolderForm('subfolder');
  view.state.folderName.value = 'Maps';
  const child = folderItems[1]!;
  view.controls.respond = async config => config.method === 'post' ? child : { items: folderItems };
  await view.state.saveFolder();
  const request = view.requests.find(request => request.method === 'post')!;
  expect(JSON.parse(request.data)).toEqual({ name: 'Maps', parentId: 11 });
  expect(view.navigations).toEqual([{ name: 'file-library', query: { folder: '12' } }]);
});

test('moving a file sends only the changed folder field and does not reupload the ZIP', async () => {
  const view = page('admin', 'file-edit'); await settle();
  view.state.folderId.value = '12';
  expect(view.state.hasChanges.value).toBe(true);
  view.controls.respond = async () => ({ ...entry, folderId: 12 });
  await view.state.submitUpload();
  const request = view.requests.find(request => request.method === 'patch')!;
  expect([...request.data.entries()]).toEqual([['folderId', '12']]);
  expect(view.navigations).toEqual([{ name: 'file-library', query: { folder: '12' } }]);
});

test('an upload includes its folder in the same multipart request and waits for server confirmation', async () => {
  const view = page('admin', 'file-create'); await settle();
  draft(view.state);
  view.state.folderId.value = '12';
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = () => pending.promise;
  const saving = view.state.submitUpload();
  expect(view.navigations).toEqual([]);
  expect(view.requests.find(request => request.method === 'post')?.data.get('folderId')).toBe('12');
  pending.resolve({ ...entry, folderId: 12 });
  await saving;
  expect(view.navigations).toEqual([{ name: 'file-library', query: { folder: '12' } }]);
});

test('an admin can import a URL with optional metadata and set the distribution badge', async () => {
  const view = page('admin', 'file-import'); await settle();
  view.state.sourceUrl.value = 'file:///tmp/archive.zip';
  await view.state.submitUpload();
  expect(view.state.sourceError.value).not.toBe('');
  expect(view.requests.some(request => request.method === 'post')).toBe(false);

  const sourceUrl = 'https://example.com/download.zip?token=signed';
  view.state.sourceUrl.value = ` ${sourceUrl} `;
  view.state.folderId.value = '12';
  view.state.notForDistribution.value = true;
  view.controls.respond = async () => ({ ...entry, sourceUrl, folderId: 12, notForDistribution: true });
  await view.state.submitUpload();
  const request = view.requests.find(request => request.method === 'post')!;
  expect(request.url).toBe('/library-files/import');
  expect(JSON.parse(request.data)).toEqual({ sourceUrl, folderId: 12, os: 'any', notForDistribution: true });
  expect(request.timeout).toBe(0);
  expect(view.navigations).toEqual([{ name: 'file-library', query: { folder: '12' } }]);
});

test('admins see a distribution badge beside the file and retain the download link', async () => {
  const view = page('admin'); await settle();
  view.controls.respond = async () => ({ ...result, items: [{ ...entry, notForDistribution: true }] });
  await view.state.loadFiles();
  const tree = nodes(view.tree());
  expect(tree.some(node => node.type === 'span' && node.children === 'Not for distribution')).toBe(true);
  expect(tree.find(node => node.type === 'a')?.props.href).toBe(entry.downloadUrl);
});

test('a file is deleted from its Edit page only after confirmation', async () => {
  const view = page('admin', 'file-edit'); await settle();
  view.route.query.folder = '12';
  const button = nodes(view.tree()).find(node => node.type === 'button' && node.children === 'Delete file');
  expect(button).toBeDefined();

  let confirmed = false;
  const prompts: string[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { confirm: (message: string) => { prompts.push(message); return confirmed; } },
  });
  try {
    await button.props.onClick();
    expect(prompts[0]).toContain('attachments');
    expect(view.requests.some(request => request.method === 'delete')).toBe(false);

    confirmed = true;
    await button.props.onClick();
    expect(view.requests.find(request => request.method === 'delete')?.url).toBe('/library-files/1');
    expect(view.navigations).toEqual([{ name: 'file-library', query: { folder: '12' } }]);
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('the read-only archive page links into folders and preserves the surrounding library folder', async () => {
  const view = page(null, 'file-view'); await settle();
  view.route.query.folder = '12';
  const root = nodes(view.tree());
  expect(root.find(node => node.type === 'a')?.props.href).toBe(entry.downloadUrl);
  expect(root.find(node => node.type === 'code')?.children).toBe(entry.sha1);
  expect(root.find(node => node.props?.to?.name === 'file-library')?.props.to.query).toEqual({ folder: '12' });
  const link = root.find(node => node.props?.to?.query?.path === 'maps & mods');
  expect(link?.props.to).toMatchObject({ name: 'file-view', params: { id: '1' }, query: { folder: '12', path: 'maps & mods' } });

  view.controls.respond = async () => ({
    file: entry,
    contents: { path: 'maps & mods', items: [{ name: 'level.map', kind: 'file', size: 108 }], skipped: 0, meta: result.meta },
  });
  view.route.query.path = 'maps & mods';
  await settle();
  expect(view.requests.at(-1)?.params).toEqual({ path: 'maps & mods', page: 1, perPage: 50 });
  const nested = nodes(view.tree());
  expect(nested.some(node => node.type === 'span' && node.children === 'level.map')).toBe(true);
  expect(nested.some(node => node.props?.to?.query?.path?.includes('level.map'))).toBe(false);
});

test('archive navigation preserves a valid server return target without changing folder context', async () => {
  const view = page('admin', 'file-view'); await settle();
  view.route.query.server = '7';
  const root = nodes(view.tree());
  expect(root.find(node => node.props?.to?.name === 'server-detail')?.props.to).toEqual({
    name: 'server-detail', params: { id: '7' }, query: { tab: 'files' },
  });
  expect(root.find(node => node.props?.to?.query?.path === 'maps & mods')?.props.to.query).toMatchObject({ server: '7', path: 'maps & mods' });
  view.route.query.server = '../7';
  expect(nodes(view.tree()).find(node => node.props?.to?.name === 'file-library')).toBeDefined();
});

test('legacy browser folders are cleared only after importing them to the server', async () => {
  let stored: string | null = JSON.stringify([{ id: 'local-id', name: 'Maps', fileIds: [entry.id] }]);
  const browser = {
    localStorage: {
      getItem: () => stored,
      removeItem: () => { stored = null; },
    },
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  try {
    const view = page(); await settle();
    expect(view.folders.hasBrowserFolders).toBe(true);
    const pending = Promise.withResolvers<unknown>();
    view.controls.respond = async config => config.method === 'post' ? pending.promise : { items: folderItems };
    const importing = view.folders.importBrowserFolders();
    expect(stored).not.toBeNull();
    pending.resolve(undefined);
    await importing;
    expect(stored).toBeNull();
    expect(view.folders.hasBrowserFolders).toBe(false);
    expect(JSON.parse(view.requests.find(request => request.method === 'post')!.data)).toEqual({ folders: [{ name: 'Maps', fileIds: [entry.id] }] });
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
