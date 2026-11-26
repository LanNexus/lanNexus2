import { afterEach, expect, test } from 'bun:test';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { createPinia, setActivePinia } from 'pinia';
import { api } from '../src/api/axios';
import { listLibraryFiles, uploadLibraryFile } from '../src/api/library-files';
import { useAuthStore } from '../src/stores/auth';
import { formatBytes, formatDate } from '../src/utils/format';

const source = await Bun.file(new URL('../src/views/FileLibraryView.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'library-files', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');
const template = compileTemplate({ source: descriptor.template!.content, filename: 'FileLibraryView.vue', id: 'library-files', compilerOptions: { bindingMetadata: compiled.bindings } });
const renderDeps: Record<string, unknown> = {};
const renderCode = template.code.replace(/import \{([^}]+)\} from "vue"/g, (_, names: string) => {
  for (const name of names.split(',')) {
    const [original, alias] = name.trim().split(/\s+as\s+/);
    renderDeps[alias ?? original!] = (Vue as Record<string, unknown>)[original!];
  }
  return '';
}).replace('export function render', 'function render');
const render = new Function(...Object.keys(renderDeps), `${renderCode}\nreturn render;`)(...Object.values(renderDeps));
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
async function settle() { for (let i = 0; i < 12; i++) { await Promise.resolve(); await Vue.nextTick(); } }
const entry = { id: 1, name: 'LAN tools', description: '<script>not markup</script>', os: 'linux', size: 12, createdAt: '2026-11-20T12:00:00.000Z', downloadUrl: '/api/v1/library-files/1/download' };
const result = { items: [entry], meta: { page: 1, perPage: 20, total: 1, totalPages: 1 } };

// Compile the real setup/template, use real Pinia and API functions, and replace
// only network transport, lifecycle scheduling and non-rendered child views.
function page(role: string | null = 'admin') {
  setActivePinia(createPinia());
  const auth = useAuthStore();
  auth.user = role ? { id: 1, email: 'test@example.test', displayName: null, role } : null;
  const requests: InternalAxiosRequestConfig[] = [];
  const controls = { respond: async (_config: InternalAxiosRequestConfig): Promise<unknown> => result };
  const previous = api.defaults.adapter;
  api.defaults.adapter = async config => {
    requests.push(config);
    return { data: await controls.respond(config), status: 200, statusText: 'OK', headers: {}, config };
  };
  cleanups.push(() => { api.defaults.adapter = previous; });
  const mounted: (() => void)[] = []; const unmounted: (() => void)[] = [];
  const timers = new Map<number, () => void>(); let nextTimer = 0;
  const deps = {
    _defineComponent: Vue.defineComponent, computed: Vue.computed, reactive: Vue.reactive, ref: Vue.ref, watch: Vue.watch,
    onMounted: (fn: () => void) => mounted.push(fn), onUnmounted: (fn: () => void) => unmounted.push(fn),
    setTimeout: (fn: () => void) => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout: (id: number) => timers.delete(id),
    axios, useAuthStore, listLibraryFiles, uploadLibraryFile, formatBytes, formatDate,
    PageLayout: {}, FormField: {}, Pagination: {}, Download: {}, FileArchive: {},
  };
  const component = new Function(...Object.keys(deps), `${javascript}\nreturn component;`)(...Object.values(deps));
  const scope = Vue.effectScope();
  const state = scope.run(() => component.setup({}, { expose() {} }));
  for (const fn of mounted) fn();
  let active = true;
  const unmount = () => { if (!active) return; active = false; for (const fn of unmounted) fn(); scope.stop(); };
  cleanups.push(unmount);
  return { state, auth, requests, controls, unmount,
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
  expect(view.requests[0]?.params).toEqual({ page: 1, perPage: 20, search: undefined, os: undefined });
  expect(view.state.files.value).toEqual([entry]);
  const tree = nodes(view.tree());
  expect(tree.find(node => node.type === 'a')?.props.href).toBe(entry.downloadUrl);
  expect(tree.find(node => node.props?.['aria-controls'] === 'library-upload')).toBeUndefined();
  draft(view.state); await view.state.submitUpload();
  expect(view.requests.filter(request => request.method === 'post')).toEqual([]);
});

test('search invalidates an older response immediately, debounces and combines OS with trimmed query', async () => {
  const view = page(); await settle();
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = () => pending.promise;
  view.state.changePage(3);
  const oldSignal = view.requests.at(-1)!.signal!;
  view.state.search.value = ' tools ';
  view.state.osFilter.value = 'linux';
  expect(oldSignal.aborted).toBe(true);
  pending.resolve({ items: [{ ...entry, name: 'Stale result' }], meta: { ...result.meta, page: 3 } });
  await settle();
  expect(view.state.files.value).toEqual([entry]);
  expect(view.state.currentPage.value).toBe(1);
  view.controls.respond = async () => ({ ...result, items: [] });
  view.flushTimers(); await settle();
  expect(view.requests.at(-1)?.params).toEqual({ page: 1, perPage: 20, search: 'tools', os: 'linux' });
  expect(view.state.files.value).toEqual([]);
  expect(view.state.loading.value).toBe(false);
});

test('required upload fields and ZIP extension are validated without network traffic', async () => {
  const view = page(); await settle();
  await view.state.submitUpload();
  for (const value of Object.values(view.state.fieldErrors)) expect(value).not.toBe('');
  draft(view.state); view.state.file.value = new File(['text'], 'not-a-zip.txt');
  await view.state.submitUpload();
  expect(view.state.fieldErrors.file).toContain('.zip');
  expect(view.requests.filter(request => request.method === 'post')).toHaveLength(0);
});

test('multipart upload trims metadata, has no client timeout and waits for confirmation at 100 percent', async () => {
  const view = page(); await settle(); draft(view.state);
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
  expect(view.state.uploadNotice.value).toBe('');
  pending.resolve(entry); await saving; await settle();
  expect(view.state.uploading.value).toBe(false);
  expect(view.state.uploadNotice.value).toContain('File uploaded');
  expect(view.state.file.value).toBeNull();
  expect(view.state.draft.name).toBe('');
  expect(view.requests.at(-1)?.method).toBe('get');
});

test('failed uploads retain the draft, warn about uncertain persistence and refresh the list', async () => {
  const view = page(); await settle(); draft(view.state);
  view.controls.respond = async config => {
    if (config.method === 'post') throw new axios.AxiosError('Lost response');
    return result;
  };
  await view.state.submitUpload(); await settle();
  expect(view.state.draft.name).toBe(' Tools ');
  expect(view.state.file.value.name).toBe('Tools.ZIP');
  expect(view.state.uploadError.value).toContain('may already have been saved');
  expect(view.state.uploadError.value).toContain('Check the library');
  expect(view.requests.at(-1)?.method).toBe('get');
});

test('unmount aborts both requests and ignores late completion without resetting the upload draft', async () => {
  const view = page(); await settle(); draft(view.state);
  const pending = Promise.withResolvers<unknown>();
  view.controls.respond = () => pending.promise;
  view.state.changePage(2);
  const saving = view.state.submitUpload(); await settle();
  const active = view.requests.slice(-2);
  view.unmount();
  expect(active.every(config => config.signal?.aborted)).toBe(true);
  pending.resolve(result); await saving; await settle();
  expect(view.state.draft.name).toBe(' Tools ');
  expect(view.state.uploadNotice.value).toBe('');
});
