import { afterEach, expect, test } from 'bun:test';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import * as Router from 'vue-router';
import { createPinia, disposePinia, storeToRefs } from 'pinia';
import type { InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api/axios';
import { useGamesStore } from '../src/stores/games';
import { useAuthStore } from '../src/stores/auth';
import { usePlaySessionsStore } from '../src/stores/play-sessions';
import { getAvatarUrl } from '../src/api/avatars';
import { getAuthConfig } from '../src/api/auth';
import { wsService } from '../src/services/websocket';

// Mount the real compiled views with real Router/Pinia and a memory renderer.
// Heavy child widgets are boundaries: their received identity and emitted actions
// are exercised here; their own rendering is covered by their component tests.
type Element = { type: string; text: string; props: Record<string, any>; children: Element[]; parent: Element | null; addEventListener: () => void; removeEventListener: () => void };
function element(type: string, text = ''): Element {
  return { type, text, props: {}, children: [], parent: null, addEventListener() {}, removeEventListener() {} };
}
const renderer = Vue.createRenderer<Element, Element>({
  createElement: element,
  createText: text => element('#text', text),
  createComment: text => element('#comment', text),
  setText: (node, text) => { node.text = text; },
  setElementText: (node, text) => { node.text = text; node.children = []; },
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp: (node, key, _previous, value) => { node.props[key] = value; },
  insert(node, parent, anchor) {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index < 0) parent.children.push(node); else parent.children.splice(index, 0, node);
    node.parent = parent;
  },
  remove(node) {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    node.parent = null;
  },
});

const PageLayout = Vue.defineComponent({
  props: ['loading'],
  setup(props, { slots }) {
    return () => Vue.h('page', { loading: props.loading }, [slots.title?.(), slots.actions?.(), slots.default?.()]);
  },
});
let formMount = 0;
const GameForm = Vue.defineComponent({
  props: ['game', 'submitting', 'error'], emits: ['submit', 'cancel'],
  setup(props, { emit }) {
    const mount = ++formMount;
    return () => Vue.h('game-form', {
      gameId: props.game.id, mount, submitting: props.submitting, error: props.error,
      onSave: () => emit('submit', { name: `Edited ${props.game.id}` }),
    });
  },
});
const LibraryFileAttachments = Vue.defineComponent({
  props: ['target', 'editable'],
  setup: props => () => Vue.h('attachments', { target: props.target, editable: props.editable }),
});
const GameKeys = Vue.defineComponent({ setup: () => () => Vue.h('game-keys') });

async function compileView(filename: string) {
  const source = await Bun.file(new URL(`../src/views/${filename}.vue`, import.meta.url)).text();
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id: filename, genDefaultAs: 'component' });
  const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(script.content)
    .replace(/^import .*? from .*?;?\s*$/gm, '');
  const deps: Record<string, unknown> = {
    ...Vue, ...Router, _defineComponent: Vue.defineComponent,
    useGamesStore, useAuthStore, usePlaySessionsStore, storeToRefs, getAvatarUrl, getAuthConfig,
    PageLayout, GameForm, GameKeys, LibraryFileAttachments, RunScriptPreviews: Vue.defineComponent({ setup: () => () => Vue.h('script-previews') }),
    GameRepositoryUpgrade: Vue.defineComponent({ setup: () => () => Vue.h('game-repository-upgrade') }),
  };
  const component = new Function(...Object.keys(deps), `${javascript}\nreturn component;`)(...Object.values(deps));
  const template = compileTemplate({ source: descriptor.template!.content, filename, id: filename, compilerOptions: { bindingMetadata: script.bindings, hoistStatic: false } });
  expect(template.errors).toEqual([]);
  const renderDeps: Record<string, unknown> = {};
  const code = template.code.replace(/import \{([^}]+)\} from "vue"/g, (_, names: string) => {
    for (const name of names.split(',')) {
      const [original, alias] = name.trim().split(/\s+as\s+/);
      renderDeps[alias ?? original!] = (Vue as Record<string, unknown>)[original!];
    }
    return '';
  }).replace('export function render', 'function render');
  const renderJavascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(code);
  component.render = new Function(...Object.keys(renderDeps), `${renderJavascript}\nreturn render;`)(...Object.values(renderDeps));
  return component;
}
const Edit = await compileView('GameEditView');
const Detail = await compileView('GameDetailView');
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
async function settle() { for (let i = 0; i < 24; i++) { await Promise.resolve(); await Vue.nextTick(); } }
function deferred<T>() { return Promise.withResolvers<T>(); }
function game(id: string) { return { id, name: `Game ${id}`, description: `Description ${id}`, status: 'Published', needsKey: false }; }
function session(gameId: string) {
  return { id: gameId === 'A' ? 1 : 2, gameId, gameName: `Game ${gameId}`, userId: 7, userName: `Player ${gameId}`, userEmail: null, gameIcon: null, startedAt: new Date().toISOString(), endedAt: null, duration: null };
}
function nodes(root: Element): Element[] { return [root, ...root.children.flatMap(nodes)]; }
function text(root: Element): string { return nodes(root).filter(node => node.type !== '#comment').map(node => node.text).join(' '); }

function liveConnection() {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  class Socket {
    static OPEN = 1;
    static CONNECTING = 0;
    static latest: Socket;
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    constructor() { Socket.latest = this; }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { protocol: 'https:', host: 'lan.example' } } });
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Socket });
  wsService.connect();
  Socket.latest.readyState = 1;
  Socket.latest.onopen?.();
  cleanups.push(() => {
    wsService.disconnect();
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (originalSocket) Object.defineProperty(globalThis, 'WebSocket', originalSocket);
    else Reflect.deleteProperty(globalThis, 'WebSocket');
  });
  return (type: string, payload: unknown) => Socket.latest.onmessage?.({ data: JSON.stringify({ type, payload }) });
}

async function view(kind: 'edit' | 'detail', respond?: (config: InternalAxiosRequestConfig) => unknown | Promise<unknown>) {
  const requests: InternalAxiosRequestConfig[] = [];
  const controls = { respond: respond ?? ((config: InternalAxiosRequestConfig) => {
    const id = config.url?.split('/')[2] ?? '';
    if (config.url?.endsWith('/sessions')) return config.method === 'get' ? [session(id)] : session(id);
    return config.method === 'delete' ? undefined : game(id);
  }) };
  const previous = api.defaults.adapter;
  api.defaults.adapter = async config => {
    requests.push(config);
    return { data: await controls.respond(config), status: 200, statusText: 'OK', headers: {}, config };
  };
  cleanups.push(() => { api.defaults.adapter = previous; });
  const pinia = createPinia();
  const auth = useAuthStore(pinia);
  auth.user = { id: 7, email: 'admin@example.test', displayName: null, role: 'admin' };
  const router = Router.createRouter({ history: Router.createMemoryHistory(), routes: [
    { path: '/games/:id/edit', component: Edit },
    { path: '/games/:id', component: Detail },
    { path: '/games', component: { render: () => Vue.h('games-list') } },
  ] });
  await router.push(`/games/A${kind === 'edit' ? '/edit' : ''}`);
  const root = element('root');
  const app = renderer.createApp({ render: () => Vue.h(Router.RouterView) });
  app.use(pinia); app.use(router); app.mount(root);
  cleanups.push(() => { app.unmount(); disposePinia(pinia); });
  return {
    root, requests, controls, router, store: useGamesStore(pinia),
    async go(id: string) { await router.push(`/games/${id}${kind === 'edit' ? '/edit' : ''}`); await settle(); },
    form: () => nodes(root).find(node => node.type === 'game-form'),
    attachments: () => nodes(root).filter(node => node.type === 'attachments'),
    button(label: string, last = false) {
      const matches = nodes(root).filter(node => node.type === 'button' && text(node).trim() === label);
      const found = last ? matches.at(-1) : matches[0];
      expect(found, `Expected button ${label}`).toBeDefined();
      return found!;
    },
  };
}

test('play links target the current game and server without starting a web session', async () => {
  const serverId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const page = await view('detail', request => {
    if (request.url === '/auth/config') return { serverId, mode: 'basic', protocolVersion: 1 };
    const gameId = request.url?.split('/')[2] ?? '';
    if (request.url?.endsWith('/sessions')) return [session(gameId)];
    return game(gameId);
  });
  await settle();
  const playLink = () => nodes(page.root).find(node => node.type === 'a' && text(node).trim() === 'Play');
  expect(playLink()?.props.href).toBe(`lannexus://play?game=A&server=${serverId}`);
  expect(page.button('Stop Playing')).toBeDefined();
  await page.go('B');
  expect(playLink()?.props.href).toBe(`lannexus://play?game=B&server=${serverId}`);
  expect(page.requests.filter(request => request.method === 'post')).toEqual([]);
});

test('play remains unavailable when the server identity cannot be loaded', async () => {
  const page = await view('detail', request => {
    if (request.url === '/auth/config') throw new Error('unavailable');
    if (request.url?.endsWith('/sessions')) return [];
    return game('A');
  });
  await settle();
  expect(page.button('Play').props.disabled).toBeDefined();
  expect(nodes(page.root).some(node => node.type === 'a' && text(node).trim() === 'Play')).toBe(false);
});

test('reused edit route removes A attachment-bearing form while B loads, then mounts a fresh B form', async () => {
  const page = await view('edit'); await settle();
  const first = page.form()!;
  expect(first.props.gameId).toBe('A');
  const pending = deferred<unknown>();
  page.controls.respond = () => pending.promise;
  await page.go('B');
  expect(page.form()).toBeUndefined();
  expect(text(page.root)).not.toContain('Game A');
  pending.resolve(game('B')); await settle();
  expect(page.form()?.props.gameId).toBe('B');
  expect(page.form()?.props.mount).not.toBe(first.props.mount);
});

test('imported games use curated detail until an admin confirms takeover', async () => {
  const imported = { ...game('A'), sourceRepoId: 3, sourceGameId: 'remote', needsKey: true };
  const page = await view('detail', request => request.url?.endsWith('/sessions') ? []
    : request.method === 'post' ? { ...imported, sourceRepoId: null, sourceGameId: null } : imported);
  await settle();
  expect(nodes(page.root).some(node => node.props.id === 'game-tab-files')).toBe(false);
  expect(nodes(page.root).some(node => node.props.id === 'game-tab-scripts')).toBe(false);
  expect(nodes(page.root).some(node => node.props.id === 'game-tab-configuration')).toBe(false);
  expect(nodes(page.root).some(node => node.type === 'game-keys')).toBe(true);
  expect(page.attachments()).toEqual([]);
  page.button('Convert to local game').props.onClick(); await settle();
  expect(text(page.root)).toContain('repository tracking will be removed');
  expect(page.requests.filter(request => request.method === 'post')).toEqual([]);
  page.button('Convert to local game', true).props.onClick(); await settle();
  expect(page.requests.find(request => request.method === 'post')?.url).toBe('/games/A/take-over');
  expect(nodes(page.root).some(node => node.props.id === 'game-tab-files')).toBe(true);
  expect(nodes(page.root).some(node => node.props.id === 'game-tab-scripts')).toBe(true);
  expect(page.attachments()[0]?.props.target).toEqual({ kind: 'game', id: 'A' });
  expect(text(page.root)).toContain('Edit game');
});

test('direct edit links redirect imported games to their detail', async () => {
  const page = await view('edit', request => request.url?.endsWith('/sessions') ? []
    : { ...game('A'), sourceRepoId: 3 });
  await settle();
  expect(page.router.currentRoute.value.fullPath).toBe('/games/A');
  expect(page.form()).toBeUndefined();
});

test('failed B edit read cannot expose the previously loaded A form or submit it', async () => {
  const page = await view('edit'); await settle();
  page.controls.respond = async () => { throw { response: { data: { message: 'B unavailable' } } }; };
  await page.go('B');
  expect(page.form()).toBeUndefined();
  expect(text(page.root)).not.toContain('Game A');
  expect(nodes(page.root).find(node => node.type === 'page')?.props.loading).toBe(false);
  expect(page.requests.filter(request => request.method !== 'get')).toEqual([]);
});

test('late A read cannot replace B edit display', async () => {
  const a = deferred<unknown>();
  const page = await view('edit', request => request.url === '/games/A' ? a.promise : game('B'));
  await page.go('B');
  expect(page.form()?.props.gameId).toBe('B');
  a.resolve(game('A')); await settle();
  expect(page.form()?.props.gameId).toBe('B');
  expect(text(page.root)).not.toContain('Game A');
});

test.each(['success', 'failure'])('A save snapshots A and late %s cannot redirect or corrupt B edit', async outcome => {
  const page = await view('edit'); await settle();
  const save = deferred<unknown>();
  page.controls.respond = request => request.method === 'patch' ? save.promise : game('B');
  page.form()!.props.onSave(); await settle();
  expect(page.requests.find(request => request.method === 'patch')?.url).toBe('/games/A');
  await page.go('B');
  if (outcome === 'success') save.resolve(game('A'));
  else save.reject({ response: { data: { message: 'Old A save failed' } } });
  await settle();
  expect(page.router.currentRoute.value.fullPath).toBe('/games/B/edit');
  expect(page.form()?.props).toMatchObject({ gameId: 'B', submitting: false, error: '' });
  page.controls.respond = request => request.url?.endsWith('/sessions') ? [] : game(request.url!.split('/')[2]!);
  page.form()!.props.onSave(); await settle();
  expect(page.requests.filter(request => request.method === 'patch').map(request => request.url)).toEqual(['/games/A', '/games/B']);
  expect(page.router.currentRoute.value.fullPath).toBe('/games/B');
});

test('reused detail route hides A controls during B read and targets B attachments, sessions and deletion', async () => {
  const page = await view('detail'); await settle();
  expect(page.attachments()[0]?.props.target).toEqual({ kind: 'game', id: 'A' });
  const pending = deferred<unknown>();
  page.controls.respond = request => request.url === '/games/B' && request.method === 'get'
    ? pending.promise : request.url?.endsWith('/sessions') ? [session('B')] : undefined;
  await page.go('B');
  expect(page.attachments()).toEqual([]);
  expect(text(page.root)).not.toContain('Game A');
  pending.resolve(game('B')); await settle();
  expect(page.attachments()[0]?.props.target).toEqual({ kind: 'game', id: 'B' });
  expect(page.requests.some(request => request.url === '/games/B/sessions')).toBe(true);
  expect(text(page.root)).toContain('Player B');
  expect(text(page.root)).not.toContain('Player A');
  page.button('Stop Playing').props.onClick(); await settle();
  expect(page.requests.filter(request => request.method === 'patch').map(request => request.url)).toEqual(['/games/B/sessions/2']);
  page.button('Delete game').props.onClick(); await settle();
  page.button('Delete', true).props.onClick(); await settle();
  expect(page.requests.filter(request => request.method === 'delete').map(request => request.url)).toEqual(['/games/B']);
});

test('failed B detail read cannot leave A attachments or destructive controls available', async () => {
  const page = await view('detail'); await settle();
  page.controls.respond = async () => { throw new Error('B unavailable'); };
  await page.go('B');
  expect(page.attachments()).toEqual([]);
  expect(text(page.root)).not.toContain('Game A');
  expect(nodes(page.root).some(node => node.type === 'button' && text(node).trim() === 'Delete')).toBe(false);
  expect(nodes(page.root).find(node => node.type === 'page')?.props.loading).toBe(false);
});

test('late A detail and session reads cannot put A controls or players on B', async () => {
  const a = deferred<unknown>();
  const page = await view('detail', request => request.url === '/games/A' ? a.promise
    : request.url?.endsWith('/sessions') ? [session('B')] : game('B'));
  await page.go('B');
  a.resolve(game('A')); await settle();
  expect(page.attachments()[0]?.props.target).toEqual({ kind: 'game', id: 'B' });
  expect(text(page.root)).not.toContain('Game A');
  expect(text(page.root)).not.toContain('Player A');
  expect(page.requests.filter(request => request.url === '/games/A/sessions')).toEqual([]);
});

test('A sessions resolving after B sessions never show A players under B', async () => {
  const aSessions = deferred<unknown>();
  const page = await view('detail', request => request.url === '/games/A/sessions' ? aSessions.promise
    : request.url?.endsWith('/sessions') ? [session('B')] : game(request.url!.split('/')[2]!));
  await settle();
  expect(page.requests.some(request => request.url === '/games/A/sessions')).toBe(true);
  await page.go('B');
  aSessions.resolve([session('A')]); await settle();
  expect(text(page.root)).toContain('Player B');
  expect(text(page.root)).not.toContain('Player A');
});

test('late A deletion cannot navigate away from B or expose A controls', async () => {
  const page = await view('detail'); await settle();
  const deletion = deferred<unknown>();
  page.controls.respond = request => request.method === 'delete' ? deletion.promise
    : request.url?.endsWith('/sessions') ? [session('B')] : game('B');
  page.button('Delete game').props.onClick(); await settle();
  page.button('Delete', true).props.onClick(); await settle();
  expect(page.requests.find(request => request.method === 'delete')?.url).toBe('/games/A');
  await page.go('B');
  deletion.resolve(undefined); await settle();
  expect(page.router.currentRoute.value.fullPath).toBe('/games/B');
  expect(page.attachments()[0]?.props.target).toEqual({ kind: 'game', id: 'B' });
});

test.each(['edit', 'detail'] as const)('A save completing during the pending B %s read cannot steal the selection', async kind => {
  const page = await view(kind); await settle();
  const save = deferred<unknown>();
  const b = deferred<unknown>();
  page.controls.respond = request => request.method === 'patch' ? save.promise
    : request.url === '/games/B' ? b.promise
    : request.url?.endsWith('/sessions') ? [session('B')] : game('A');
  let saving: Promise<unknown> | undefined;
  if (kind === 'edit') page.form()!.props.onSave();
  else saving = page.store.updateGame('A', { name: 'Saved A' });
  await settle();
  await page.go('B');
  save.resolve({ ...game('A'), name: 'Saved A' });
  await saving; await settle();
  expect(page.router.currentRoute.value.fullPath).toBe(`/games/B${kind === 'edit' ? '/edit' : ''}`);
  expect(page.form()).toBeUndefined();
  expect(page.attachments()).toEqual([]);
  expect(nodes(page.root).find(node => node.type === 'page')?.props.loading).toBe(true);
  expect(text(page.root)).not.toContain('Saved A');
  b.resolve(game('B')); await settle();
  if (kind === 'edit') expect(page.form()?.props.gameId).toBe('B');
  else expect(page.attachments()[0]?.props.target).toEqual({ kind: 'game', id: 'B' });
  expect(text(page.root)).not.toContain('Game A');
  expect(nodes(page.root).find(node => node.type === 'page')?.props.loading).toBe(false);
});

test.each(['edit', 'detail'] as const)('live deletion removes the verified %s record and its attachment controls', async kind => {
  const emit = liveConnection();
  const page = await view(kind); await settle();
  if (kind === 'edit') expect(page.form()?.props.gameId).toBe('A');
  else expect(page.attachments()[0]?.props.target).toEqual({ kind: 'game', id: 'A' });
  emit('game:deleted', { id: 'A' }); await settle();
  expect(page.form()).toBeUndefined();
  expect(page.attachments()).toEqual([]);
  expect(text(page.root)).not.toContain('Game A');
  expect(nodes(page.root).some(node => node.type === 'button' && text(node).trim() === 'Delete')).toBe(false);
});

test('live deletion during save removes the edit form and suppresses the late save redirect', async () => {
  const emit = liveConnection();
  const page = await view('edit'); await settle();
  const save = deferred<unknown>();
  page.controls.respond = request => request.method === 'patch' ? save.promise : game('A');
  page.form()!.props.onSave(); await settle();
  emit('game:deleted', { id: 'A' }); await settle();
  expect(page.form()).toBeUndefined();
  save.resolve(game('A')); await settle();
  expect(page.router.currentRoute.value.fullPath).toBe('/games/A/edit');
  expect(page.form()).toBeUndefined();
});
