import { afterEach, expect, test } from 'bun:test';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import { computed, defineComponent, effectScope, nextTick, reactive, ref, watch } from 'vue';
import { formatBytes } from '../src/utils/format';

const source = await Bun.file(new URL('../src/views/ServerConfigEditView.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'server-config-edit', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');
const template = compileTemplate({ source: descriptor.template!.content, filename: 'ServerConfigEditView.vue', id: 'server-config-edit', compilerOptions: { bindingMetadata: compiled.bindings } });
const renderDeps: Record<string, unknown> = {};
const renderCode = template.code.replace(/import \{([^}]+)\} from "vue"/g, (_, names: string) => {
  for (const name of names.split(',')) {
    const [original, alias] = name.trim().split(/\s+as\s+/);
    renderDeps[alias ?? original!] = original === 'resolveComponent' ? (name: string) => name : (Vue as Record<string, unknown>)[original!];
  }
  return '';
}).replace('export function render', 'function render');
const render = new Function(...Object.keys(renderDeps), `${renderCode}\nreturn render;`)(...Object.values(renderDeps));

function contentsEditorProps(state: any) {
  const tree = render({}, [], {}, Vue.proxyRefs(state), {}, {});
  function find(node: any): any {
    if (!node || typeof node !== 'object') return undefined;
    if (node.type === state.ConfigContentsEditor) return node.props;
    const children = Array.isArray(node.children) ? node.children : typeof node.children?.default === 'function' ? node.children.default() : [];
    for (const child of children) { const result = find(child); if (result) return result; }
  }
  return find(tree);
}

type Content = { content: string; revision: string; maxBytes: number };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function settle() {
  for (let i = 0; i < 8; i++) { await Promise.resolve(); await nextTick(); }
}
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function editor(options: { id?: unknown; configId?: unknown; role?: string; metadata?: any; metadataRead?: () => Promise<any>; read?: () => Promise<Content>; cached?: boolean; htmlLocked?: boolean; bodyLocked?: boolean; appInert?: boolean; previousFocus?: 'element' | 'nonHTMLElement' | 'null' } = {}) {
  const route = reactive({ name: 'server-config-edit', params: { id: Object.hasOwn(options, 'id') ? options.id : '7', configId: Object.hasOwn(options, 'configId') ? options.configId : '11' }, query: {}, hash: '' });
  const auth = reactive<{ user: { role: string } | null }>({ user: { role: options.role ?? 'admin' } });
  const metadata = options.metadata ?? { id: 7, name: 'Dedicated server', configs: [{ id: 11, serverId: 7, name: 'server.cfg', url: '/server.cfg' }, { id: 12, serverId: 7, name: 'other.cfg', url: '/other.cfg' }] };
  const reads: { id: number; configId: number }[] = [];
  const metadataReads: number[] = [];
  const saves: { id: number; configId: number; payload: { content: string; revision: string } }[] = [];
  const invalidations: (number | undefined)[] = [];
  const redirects: string[] = [];
  const controls = {
    confirm: true,
    metadata: options.metadataRead ?? (async (): Promise<any> => metadata),
    read: options.read ?? (async (): Promise<Content> => ({ content: 'port=1234\n', revision: 'revision-1', maxBytes: 65536 })),
    save: async (): Promise<{ revision: string; config?: any }> => ({ revision: 'revision-2', config: metadata.configs[0] }),
  };
  let token = 0;
  const store = reactive({
    current: (options.cached ? metadata : null) as any, configs: [] as any[], loading: false,
    async fetchServer(id: number) {
      const owned = ++token;
      metadataReads.push(id);
      const value = await controls.metadata();
      if (owned === token) { store.current = value; store.configs = value?.configs ?? []; }
      return value;
    },
    getDetailReadToken() { return token; },
    invalidateDetailReads(owned?: number) { invalidations.push(owned); if (owned === undefined || owned === token) token++; },
    async saveConfigContent(id: number, configId: number, payload: { content: string; revision: string }) {
      saves.push({ id, configId, payload });
      return controls.save();
    },
  });
  const guards: { leave?: () => boolean; update?: (to: typeof route, from: typeof route) => boolean } = {};
  const mounted: (() => void)[] = [];
  const unmounted: (() => void)[] = [];
  const listeners = new Map<string, Function>();
  function element(locked = false) {
    const classes = new Set(locked ? ['overflow-hidden', 'existing-class'] : ['existing-class']);
    return {
      classList: {
        contains: (name: string) => classes.has(name),
        add: (...names: string[]) => { for (const name of names) classes.add(name); },
        remove: (...names: string[]) => { for (const name of names) classes.delete(name); },
        toggle: (name: string, force = !classes.has(name)) => { if (force) classes.add(name); else classes.delete(name); return force; },
      },
    };
  }
  const html = element(options.htmlLocked);
  const body = element(options.bodyLocked);
  const app = { inert: options.appInert ?? false };
  const focusCalls: { options: unknown; appInert: boolean; htmlLocked: boolean; bodyLocked: boolean }[] = [];
  class HTMLElementStub {
    isConnected = true;
    inertAncestor = false;
    closest(selector: string) {
      expect(selector).toBe('[inert]');
      return app.inert || this.inertAncestor ? app : null;
    }
    focus(options: unknown) {
      focusCalls.push({ options, appInert: app.inert, htmlLocked: html.classList.contains('overflow-hidden'), bodyLocked: body.classList.contains('overflow-hidden') });
    }
  }
  const focusTarget = new HTMLElementStub();
  const previousFocus = options.previousFocus === 'null' ? null
    : options.previousFocus === 'nonHTMLElement' ? { focus: focusTarget.focus.bind(focusTarget) }
    : focusTarget;
  const document = { documentElement: html, body, activeElement: previousFocus, getElementById: (id: string) => id === 'app' ? app : null };
  const deps = {
    _defineComponent: defineComponent, ref, computed, watch, nextTick,
    onMounted: (fn: () => void) => mounted.push(fn), onUnmounted: (fn: () => void) => unmounted.push(fn),
    onBeforeRouteLeave: (fn: NonNullable<typeof guards.leave>) => { guards.leave = fn; },
    onBeforeRouteUpdate: (fn: NonNullable<typeof guards.update>) => { guards.update = fn; },
    useRoute: () => route, useRouter: () => ({ push() {}, replace(path: string) { redirects.push(path); } }),
    useAuthStore: () => auth, useServersStore: () => store,
    getServerConfigContent: (id: number, configId: number) => { reads.push({ id, configId }); return controls.read(); },
    confirm: () => controls.confirm, formatBytes, PageLayout: {}, ConfigContentsEditor: {}, X: {}, document, HTMLElement: HTMLElementStub,
    window: { addEventListener: (name: string, fn: Function) => listeners.set(name, fn), removeEventListener: (name: string, fn: Function) => { if (listeners.get(name) === fn) listeners.delete(name); } },
  };
  const component = new Function(...Object.keys(deps), `${javascript}\nreturn component;`)(...Object.values(deps));
  const scope = effectScope();
  const state = scope.run(() => component.setup({}, { expose() {} }));
  for (const mount of mounted) mount();
  let active = true;
  const unmount = () => { if (!active) return; active = false; for (const fn of unmounted) fn(); scope.stop(); };
  cleanups.push(unmount);
  return { state, route, auth, store, controls, reads, metadataReads, saves, guards, invalidations, unmount, listeners, redirects, html, body, app, focusTarget, focusCalls };
}

test('direct deep link fetches server metadata and opens only the associated file without a form draft', async () => {
  const page = editor();
  await settle();
  expect(page.metadataReads).toEqual([7]);
  expect(page.reads).toEqual([{ id: 7, configId: 11 }]);
  expect(page.state.fileDraft.value).toBe('port=1234\n');
  expect(page.state.fileDirty.value).toBe(false);
  await page.state.saveFileContents();
  expect(page.saves).toEqual([]);
  page.state.fileDraft.value = '';
  await page.state.saveFileContents();
  expect(page.saves).toEqual([{ id: 7, configId: 11, payload: { content: '', revision: 'revision-1' } }]);
  expect(page.state.fileDirty.value).toBe(false);
  page.state.fileDraft.value = 'next';
  await page.state.saveFileContents();
  expect(page.saves[1]?.payload.revision).toBe('revision-2');
});

test('imported server config edit links open the associated file', async () => {
  const page = editor({ metadata: { id: 7, name: 'Imported', sourceRepoId: 4,
    configs: [{ id: 11, serverId: 7, name: 'server.cfg', url: '/server.cfg' }] } });
  await settle();
  expect(page.redirects).toEqual([]);
  expect(page.reads).toEqual([{ id: 7, configId: 11 }]);
  expect(page.state.fileDraft.value).toBe('port=1234\n');
});

test('opening from a loaded server reuses its metadata without replacing the underlying detail', async () => {
  const page = editor({ cached: true });
  await settle();
  expect(page.metadataReads).toEqual([]);
  expect(page.reads).toEqual([{ id: 7, configId: 11 }]);
  expect(page.state.fileDraft.value).toBe('port=1234\n');
  page.unmount();
  expect(page.invalidations).toEqual([]);
});

test('Ctrl+S and Cmd+S save the dirty config draft and prevent the browser save action', async () => {
  const page = editor();
  await settle();
  page.state.fileDraft.value = 'port=4321\n';
  const onKeydown = page.listeners.get('keydown');
  expect(onKeydown).toBeDefined();

  let prevented = false;
  onKeydown!({ key: 's', ctrlKey: true, metaKey: false, preventDefault: () => { prevented = true; } });
  await settle();
  expect(prevented).toBe(true);
  expect(page.saves).toEqual([{ id: 7, configId: 11, payload: { content: 'port=4321\n', revision: 'revision-1' } }]);

  page.state.fileDraft.value = 'port=4322\n';
  onKeydown!({ key: 's', ctrlKey: false, metaKey: true, preventDefault() {} });
  await settle();
  expect(page.saves[1]?.payload).toEqual({ content: 'port=4322\n', revision: 'revision-2' });
});

test('config editor removes its save shortcut when unmounted', async () => {
  const page = editor();
  expect(page.listeners.has('keydown')).toBe(true);
  page.unmount();
  expect(page.listeners.has('keydown')).toBe(false);
});

test('the contents editor receives the actual filename, draft and validation error and locks during saves', async () => {
  const page = editor({ metadata: { id: 7, name: 'Server', configs: [{ id: 11, serverId: 7, name: 'Friendly display name', filename: 'server.YAML', url: '/server.yml' }] } });
  await settle();
  let props = contentsEditorProps(page.state);
  expect(props.filename).toBe('server.YAML');
  expect(props.id).toBe('config-file-contents');
  expect(props.label).toBe('File contents');
  expect(props['model-value']).toBe('port=1234\n');
  expect(props.disabled).toBe(false);
  props['onUpdate:modelValue']('draft');
  expect(page.state.fileDraft.value).toBe('draft');
  const pending = deferred<{ revision: string }>();
  page.controls.save = () => pending.promise;
  const saving = page.state.saveFileContents();
  props = contentsEditorProps(page.state);
  expect(props.disabled).toBe(true);
  expect(props['model-value']).toBe('draft');
  pending.resolve({ revision: 'r2' });
  await saving;
  expect(contentsEditorProps(page.state).disabled).toBe(false);
  page.state.fileDraft.value = 'x'.repeat(65537);
  props = contentsEditorProps(page.state);
  expect(props.error).toBe(page.state.fileLimitError.value);
  expect(props.error).not.toBe('');
});

test('fullscreen template keeps a bounded flex height chain and accessible toolbar actions', () => {
  // Structural contract only: headless compilation cannot establish actual browser layout.
  const markup = descriptor.template!.content;
  expect(markup).toMatch(/<Teleport\s+to="body"/);
  expect(markup).not.toContain('<PageLayout');
  const tags = markup.match(/<[\w-]+\b[^>]*>/g) ?? [];
  const viewport = tags.find(tag => /class="[^"]*\bfixed\b/.test(tag));
  for (const utility of ['inset-0', 'flex', 'flex-col', 'overflow-hidden']) {
    expect(viewport).toContain(utility);
  }
  const form = tags.find(tag => tag.startsWith('<form'));
  const section = tags.find(tag => tag.startsWith('<section'));
  const fieldset = tags.find(tag => tag.startsWith('<fieldset'));
  for (const container of [section, form, fieldset]) {
    const classes = container?.match(/class="([^"]*)"/)?.[1]?.split(/\s+/) ?? [];
    for (const utility of ['flex', 'flex-col', 'flex-1', 'min-h-0', 'overflow-hidden']) expect(classes).toContain(utility);
    expect(classes).not.toContain('h-full');
    expect(classes.some(value => /^(?:[\w-]+:)?p[xytrblse]?-(?!0$)/.test(value))).toBe(false);
    expect(classes.some(value => /^(?:[\w-]+:)?overflow-(?:auto|scroll|y-auto|y-scroll)$/.test(value))).toBe(false);
  }
  for (const utility of ['m-0', 'min-w-0', 'border-0', 'p-0']) expect(fieldset).toContain(utility);
  expect(viewport).toContain('aria-labelledby="config-editor-heading"');
  expect(viewport).toContain('role="dialog"');
  expect(viewport).toContain('aria-modal="true"');
  expect(viewport).toContain('@keydown="containDialogFocus"');
  expect(tags.find(tag => tag.startsWith('<h1'))).toContain('id="config-editor-heading"');
  expect(tags.find(tag => tag.startsWith('<h1'))).toContain('tabindex="-1"');
  const save = tags.find(tag => tag.startsWith('<button') && tag.includes('type="submit"'));
  expect(save).toContain('form="config-contents-form"');
  expect(form).toContain('id="config-contents-form"');
  const toolbar = markup.match(/<header\b[\s\S]*?<\/header>/)?.[0];
  expect(toolbar).toMatch(/<span\b[^>]*v-if="fileDirty"[^>]*>Unsaved changes<\/span>/);
  expect(markup.match(/Unsaved changes/g)).toHaveLength(1);
  expect(markup).not.toContain('fileBytes');
  expect(markup).not.toContain('fileMaxBytes');
  expect(markup).not.toContain('fileLimitLabel');
  expect(markup).not.toContain('UTF-8 bytes');
  expect(markup).toContain('@submit.prevent="saveFileContents"');
  expect(markup).toContain('@click="reloadFileContents"');
  expect(markup).toContain(':href="editingFile.url"');
  expect(markup).toContain('download');
  expect(markup).toContain('Back to server');
  expect(markup).toContain('Save file');
  expect(markup).toContain('role="alert"');
  expect(markup).toContain('role="status"');
});

test('dialog focus wraps at its boundaries and respects handled editor keys', () => {
  const page = editor();
  const first = { getClientRects: () => [1], contains: (target: unknown) => target === first, focus: () => { focused = 'first'; } };
  const last = { getClientRects: () => [1], contains: (target: unknown) => target === last, focus: () => { focused = 'last'; } };
  let focused = '';
  page.state.modalSurface.value = { querySelectorAll: () => [first, last] };
  let prevented = false;
  const event = { key: 'Tab', defaultPrevented: false, shiftKey: true, target: first, preventDefault: () => { prevented = true; } };
  page.state.containDialogFocus(event);
  expect(prevented).toBe(true);
  expect(focused).toBe('last');
  prevented = false;
  page.state.containDialogFocus({ ...event, shiftKey: false, target: last });
  expect(prevented).toBe(true);
  expect(focused).toBe('first');
  prevented = false;
  page.state.containDialogFocus({ ...event, defaultPrevented: true, target: first });
  expect(prevented).toBe(false);
});

test('invalid positive safe digit IDs and non-admin deep links never read metadata or contents', async () => {
  for (const invalid of [undefined, null, [], ['7'], '0', '-1', '1.5', '1e2', '7x', 'Infinity', '9007199254740992', ' ', '']) {
    for (const key of ['id', 'configId']) {
      const page = editor({ [key]: invalid });
      await settle();
      expect(page.metadataReads).toEqual([]);
      expect(page.reads).toEqual([]);
    }
  }
  const page = editor({ role: 'user' });
  await settle();
  expect(page.metadataReads).toEqual([]);
  expect(page.reads).toEqual([]);
  expect(page.redirects).toEqual(['/']);
});

test('missing or mismatched metadata never authorizes a file content read', async () => {
  for (const metadata of [
    { id: 8, configs: [{ id: 11, serverId: 7 }] },
    { id: 7, configs: [{ id: 12, serverId: 7 }] },
    { id: 7, configs: [{ id: 11, serverId: 8 }] },
  ]) {
    const page = editor({ metadata });
    await settle();
    expect(page.metadataReads).toEqual([7]);
    expect(page.reads).toEqual([]);
    expect(page.state.fileDraft.value).toBe('');
  }
});

test('empty files, BOM and uniform LF, CRLF and CR round-trip without losing encoding conventions', async () => {
  for (const content of ['', '\uFEFFa\r\nb\r\n', 'a\nb\n', 'a\rb\r']) {
    const page = editor({ read: async () => ({ content, revision: 'r1', maxBytes: 10485760 }) });
    await settle();
    expect(page.state.fileRevision.value).toBe('r1');
    expect(page.state.fileDraft.value).toBe(content.replace(/^\uFEFF/, '').replace(/\r\n|\r/g, '\n'));
    expect(page.state.fileNewlineWarning.value).toBe('');
    page.state.fileDraft.value += 'é\n';
    await page.state.saveFileContents();
    const newline = content.match(/\r\n|\r|\n/)?.[0] ?? '\n';
    expect(page.saves[0]?.payload.content).toBe(content + `é${newline}`);
  }
});

test('mixed line endings warn and normalize to the first loaded convention only on explicit save', async () => {
  const page = editor({ read: async () => ({ content: '\uFEFFa\r\nb\nc\r', revision: 'mixed', maxBytes: 10485760 }) });
  await settle();
  expect(page.state.fileNewlineWarning.value).toContain('mixed line endings');
  expect(page.state.fileNewlineWarning.value).toContain('CRLF');
  expect(page.saves).toEqual([]);
  page.state.fileDraft.value += 'd\n';
  await page.state.saveFileContents();
  expect(page.saves[0]?.payload.content).toBe('\uFEFFa\r\nb\r\nc\r\nd\r\n');
  expect(page.state.fileNewlineWarning.value).toBe('');
});

test('advertised dynamic byte caps include BOM and restored CRLF at the exact 10 MiB boundary', async () => {
  for (const maxBytes of [65536, 10485760]) {
    const page = editor({ read: async () => ({ content: '\uFEFFa\r\n', revision: 'boundary', maxBytes }) });
    await settle();
    const exact = 'é'.repeat((maxBytes - 6) / 2) + 'x\n';
    page.state.fileDraft.value = exact + 'x';
    expect(page.state.fileBytes.value).toBe(maxBytes + 1);
    expect(page.state.fileLimitError.value).toContain(maxBytes === 10485760 ? '10 MiB' : '64 KiB');
    await page.state.saveFileContents();
    expect(page.saves).toEqual([]);
    expect(page.state.fileDraft.value).toBe(exact + 'x');
    page.state.fileDraft.value = exact;
    expect(page.state.fileBytes.value).toBe(maxBytes);
    expect(page.state.fileLimitError.value).toBe('');
    await page.state.saveFileContents();
    expect(page.saves[0]?.payload).toEqual({ content: '\uFEFF' + exact.replace(/\n/g, '\r\n'), revision: 'boundary' });
  }
  const small = editor({ read: async () => ({ content: '', revision: 'small', maxBytes: 7 }) });
  await settle();
  expect(small.state.fileLimitLabel.value).toBe('7 bytes');
  small.state.fileDraft.value = 'éééx';
  expect(small.state.fileLimitError.value).toBe('');
  small.state.fileDraft.value += 'x';
  await small.state.saveFileContents();
  expect(small.saves).toEqual([]);
});

test('conflicts preserve drafts, block retry saves and require explicit consent before reload', async () => {
  const page = editor();
  await settle();
  page.state.fileDraft.value = 'my important draft';
  page.controls.save = async () => { throw { response: { status: 409 } }; };
  await page.state.saveFileContents();
  expect(page.state.fileConflict.value).toBe(true);
  expect(page.state.fileEditorError.value).toContain('Your draft is preserved');
  expect(page.state.fileDraft.value).toBe('my important draft');
  await page.state.saveFileContents();
  expect(page.saves).toHaveLength(1);
  page.controls.confirm = false;
  await page.state.reloadFileContents();
  expect(page.reads).toHaveLength(1);
  expect(page.state.fileDraft.value).toBe('my important draft');
  page.controls.confirm = true;
  page.controls.read = async () => ({ content: 'external change', revision: 'external', maxBytes: 7 });
  await page.state.reloadFileContents();
  expect(page.state.fileDraft.value).toBe('external change');
  expect(page.state.fileRevision.value).toBe('external');
  expect(page.state.fileConflict.value).toBe(false);
  expect(page.state.fileDirty.value).toBe(false);
  expect(page.state.fileEditorError.value).toBe('');
});

test('load and save errors are retryable without losing drafts or pretending to save', async () => {
  const page = editor({ read: async () => { throw { response: { data: { message: 'Binary files cannot be edited' } } }; } });
  await settle();
  expect(page.state.fileEditorError.value).toBe('Binary files cannot be edited');
  expect(page.state.fileLoading.value).toBe(false);
  expect(page.state.fileMaxBytes.value).toBe(10485760);
  await page.state.saveFileContents();
  expect(page.saves).toEqual([]);
  page.controls.read = async () => ({ content: 'old', revision: 'r1', maxBytes: 65536 });
  await page.state.reloadFileContents();
  page.state.fileDraft.value = 'retry draft';
  page.controls.save = async () => { throw new Error('offline'); };
  await page.state.saveFileContents();
  expect(page.state.fileEditorError.value).toContain('Your draft is preserved');
  expect(page.state.fileConflict.value).toBe(false);
  expect(page.state.fileSaving.value).toBe(false);
  expect(page.state.fileDraft.value).toBe('retry draft');
  expect(page.state.fileDirty.value).toBe(true);
  page.controls.save = async () => ({ revision: 'r2', config: page.state.editingFile.value });
  await page.state.saveFileContents();
  expect(page.saves).toHaveLength(2);
  expect(page.state.fileEditorError.value).toBe('');
  expect(page.state.fileDirty.value).toBe(false);
  expect(page.state.fileRevision.value).toBe('r2');
});

test('metadata errors can be retried by revisiting and never dispatch an unauthorized content read', async () => {
  const page = editor({ metadataRead: async () => { throw { response: { data: { message: 'Server unavailable' } } }; } });
  await settle();
  expect(page.state.fileEditorError.value).toBe('Server unavailable');
  expect(page.state.loading.value).toBe(false);
  expect(page.reads).toEqual([]);
  page.controls.metadata = async () => ({ id: 7, name: 'Restored', configs: [{ id: 12, serverId: 7 }] });
  page.route.params.configId = '12';
  await settle();
  expect(page.state.fileEditorError.value).toBe('');
  expect(page.reads).toEqual([{ id: 7, configId: 12 }]);
});

test('pending saves lock duplicate saves, reload, navigation and browser unload until completion', async () => {
  const page = editor();
  await settle();
  page.state.fileDraft.value = 'changed';
  const pending = deferred<{ revision: string; config?: any }>();
  page.controls.save = () => pending.promise;
  const saving = page.state.saveFileContents();
  expect(page.state.fileSaving.value).toBe(true);
  await page.state.saveFileContents();
  await page.state.reloadFileContents();
  expect(page.guards.leave!()).toBe(false);
  expect(page.guards.update!(page.route, page.route)).toBe(false);
  const event = { prevented: false, returnValue: undefined as unknown, preventDefault() { this.prevented = true; } };
  page.state.guardFileUnload(event);
  expect(event.prevented).toBe(true);
  expect(event.returnValue).toBe('');
  expect(page.saves).toHaveLength(1);
  expect(page.reads).toHaveLength(1);
  pending.resolve({ revision: 'saved', config: page.state.editingFile.value });
  await saving;
  expect(page.state.fileSaving.value).toBe(false);
  expect(page.guards.leave!()).toBe(true);
  expect(descriptor.template!.content).toContain('<fieldset :disabled="fileSaving"');
});

test('dirty drafts guard either route ID and unload while query/hash updates preserve the editor', async () => {
  const page = editor();
  await settle();
  page.state.fileDraft.value = 'unsaved';
  page.controls.confirm = false;
  expect(page.guards.leave!()).toBe(false);
  expect(page.guards.update!({ ...page.route, params: { id: '8', configId: '11' } }, page.route)).toBe(false);
  expect(page.guards.update!({ ...page.route, params: { id: '7', configId: '12' } }, page.route)).toBe(false);
  expect(page.guards.update!({ ...page.route, query: { tab: 'file' }, hash: '#contents' }, page.route)).toBe(true);
  // Vue Router replaces the params object even when only query/hash changes.
  page.route.params = { id: '7', configId: '11' };
  page.route.query = { tab: 'file' };
  page.route.hash = '#contents';
  await settle();
  expect(page.state.fileDraft.value).toBe('unsaved');
  expect(page.metadataReads).toEqual([7]);
  expect(page.reads).toHaveLength(1);
  const event = { prevented: false, returnValue: undefined as unknown, preventDefault() { this.prevented = true; } };
  page.state.guardFileUnload(event);
  expect(event.prevented).toBe(true);
  page.controls.confirm = true;
  expect(page.guards.leave!()).toBe(true);
});

test('same-server file changes and server changes clear drafts and automatically load the new IDs', async () => {
  const page = editor();
  await settle();
  page.state.fileDraft.value = 'old draft';
  page.route.params.configId = '12';
  await settle();
  expect(page.metadataReads).toEqual([7]);
  expect(page.reads).toEqual([{ id: 7, configId: 11 }, { id: 7, configId: 12 }]);
  expect(page.state.fileDirty.value).toBe(false);
  page.controls.metadata = async () => ({ id: 8, name: 'Other', configs: [{ id: 12, serverId: 8 }] });
  page.route.params.id = '8';
  await settle();
  expect(page.reads.at(-1)).toEqual({ id: 8, configId: 12 });
  expect(page.state.serverName.value).toBe('Other');
});

test('revoking admin access clears sensitive contents and prevents further reads and writes', async () => {
  for (const user of [null, { role: 'user' }]) {
    const page = editor();
    await settle();
    page.state.fileDraft.value = 'private draft';
    page.auth.user = user;
    await settle();
    expect(page.state.fileDraft.value).toBe('');
    expect(page.state.fileRevision.value).toBeNull();
    expect(page.state.editingFile.value).toBeNull();
    expect(page.state.serverName.value).toBe('');
    expect(page.redirects).toEqual([user ? '/' : '/login']);
    await page.state.reloadFileContents();
    await page.state.saveFileContents();
    expect(page.reads).toHaveLength(1);
    expect(page.saves).toEqual([]);
  }
});

test('unmount removes unload listener and releases only the detail read token owned by this page', async () => {
  const pending = deferred<any>();
  const page = editor({ metadataRead: () => pending.promise });
  expect(page.listeners.has('beforeunload')).toBe(true);
  const owned = page.store.getDetailReadToken();
  const newer = page.store.fetchServer(8);
  const current = page.store.getDetailReadToken();
  page.unmount();
  expect(page.listeners.has('beforeunload')).toBe(false);
  expect(page.invalidations).toEqual([owned]);
  expect(page.store.getDetailReadToken()).toBe(current);
  pending.resolve({ id: 8, name: 'new owner', configs: [] });
  await newer;
  await settle();
  expect(page.reads).toEqual([]);
  expect(page.store.current.id).toBe(8);
});

test('fullscreen locks background scrolling and focus, then restores each original lock independently', async () => {
  for (const htmlLocked of [false, true]) {
    for (const bodyLocked of [false, true]) {
      for (const appInert of [false, true]) {
        const page = editor({ htmlLocked, bodyLocked, appInert });
        await settle();
        expect(page.html.classList.contains('overflow-hidden')).toBe(true);
        expect(page.body.classList.contains('overflow-hidden')).toBe(true);
        expect(page.app.inert).toBe(true);
        page.unmount();
        expect(page.html.classList.contains('overflow-hidden')).toBe(htmlLocked);
        expect(page.body.classList.contains('overflow-hidden')).toBe(bodyLocked);
        expect(page.app.inert).toBe(appInert);
        expect(page.html.classList.contains('existing-class')).toBe(true);
        expect(page.body.classList.contains('existing-class')).toBe(true);
        expect(page.listeners.size).toBe(0);
      }
    }
  }
});

test('leaving fullscreen restores connected background focus once after unlocking the app', async () => {
  const page = editor();
  await settle();
  expect(page.focusCalls).toEqual([]);
  expect(page.app.inert).toBe(true);
  page.unmount();
  page.unmount();
  expect(page.focusCalls).toEqual([{
    options: { preventScroll: true }, appInert: false, htmlLocked: false, bodyLocked: false,
  }]);
});

test('leaving fullscreen never focuses removed, inert, non-HTML or absent previous targets', async () => {
  for (const target of ['disconnected', 'inertAncestor', 'inertApp', 'nonHTMLElement', 'null'] as const) {
    const page = editor({
      previousFocus: target === 'nonHTMLElement' || target === 'null' ? target : 'element',
      appInert: target === 'inertApp',
    });
    await settle();
    if (target === 'disconnected') page.focusTarget.isConnected = false;
    if (target === 'inertAncestor') page.focusTarget.inertAncestor = true;
    page.unmount();
    expect(page.focusCalls).toEqual([]);
    expect(page.app.inert).toBe(target === 'inertApp');
    expect(page.html.classList.contains('overflow-hidden')).toBe(false);
    expect(page.body.classList.contains('overflow-hidden')).toBe(false);
  }
});

test('redirected editors release fullscreen state and watchers on unmount without issuing more reads', async () => {
  for (const initialRole of ['admin', 'user']) {
    const page = editor({ role: initialRole });
    await settle();
    if (initialRole === 'admin') {
      page.auth.user = null;
      await settle();
    }
    expect(page.redirects).toEqual([initialRole === 'admin' ? '/login' : '/']);
    const metadataCount = page.metadataReads.length;
    const readCount = page.reads.length;
    page.unmount();
    page.auth.user = { role: 'admin' };
    page.route.params.configId = '12';
    await settle();
    expect(page.metadataReads).toHaveLength(metadataCount);
    expect(page.reads).toHaveLength(readCount);
    expect(page.html.classList.contains('overflow-hidden')).toBe(false);
    expect(page.body.classList.contains('overflow-hidden')).toBe(false);
    expect(page.app.inert).toBe(false);
    expect(page.listeners.size).toBe(0);
  }
});

test('stale metadata success and failure cannot replace a newer file editor', async () => {
  for (const fail of [false, true]) {
    const pending = deferred<any>();
    const page = editor({ metadataRead: () => pending.promise });
    page.controls.metadata = async () => ({ id: 7, name: 'current server', configs: [{ id: 12, serverId: 7 }] });
    page.controls.read = async () => ({ content: 'current', revision: 'current', maxBytes: 7 });
    page.route.params.configId = '12';
    await settle();
    if (fail) pending.reject(new Error('old metadata failed'));
    else pending.resolve({ id: 7, name: 'old server', configs: [{ id: 11, serverId: 7 }] });
    await settle();
    expect(page.reads).toEqual([{ id: 7, configId: 12 }]);
    expect(page.state.fileDraft.value).toBe('current');
    expect(page.state.serverName.value).toBe('current server');
    expect(page.state.fileEditorError.value).toBe('');
    expect(page.state.loading.value).toBe(false);
  }
});

test('metadata completing after auth revocation or unmount cannot launch a content read', async () => {
  for (const abandon of ['auth', 'unmount']) {
    for (const fail of [false, true]) {
      const pending = deferred<any>();
      const page = editor({ metadataRead: () => pending.promise });
      if (abandon === 'auth') page.auth.user = null;
      else page.unmount();
      if (fail) pending.reject(new Error('stale metadata error'));
      else pending.resolve({ id: 7, name: 'old server', configs: [{ id: 11, serverId: 7 }] });
      await settle();
      expect(page.reads).toEqual([]);
      expect(page.state.editingFile.value).toBeNull();
      expect(page.state.fileDraft.value).toBe('');
      expect(page.state.fileEditorError.value).toBe('');
    }
  }
});

test('a save acknowledges only the submitted snapshot, not a draft changed while awaiting the server', async () => {
  const page = editor();
  await settle();
  page.state.fileDraft.value = 'submitted';
  const pending = deferred<{ revision: string; config?: any }>();
  page.controls.save = () => pending.promise;
  const saving = page.state.saveFileContents();
  page.state.fileDraft.value = 'newer unsaved draft';
  pending.resolve({ revision: 'r2', config: page.state.editingFile.value });
  await saving;
  expect(page.saves[0]?.payload.content).toBe('submitted');
  expect(page.state.fileDraft.value).toBe('newer unsaved draft');
  expect(page.state.fileDirty.value).toBe(true);
  expect(page.state.fileRevision.value).toBe('r2');
});

test('stale content success and failure cannot restore abandoned contents or overwrite newer limits', async () => {
  for (const abandon of ['route', 'auth', 'unmount']) {
    for (const fail of [false, true]) {
      const pending = deferred<Content>();
      const page = editor({ read: () => pending.promise });
      await settle();
      expect(page.state.fileLoading.value).toBe(true);
      if (abandon === 'route') {
        page.controls.read = async () => ({ content: 'current', revision: 'current', maxBytes: 10485760 });
        page.route.params.configId = '12';
      } else if (abandon === 'auth') page.auth.user = null;
      else page.unmount();
      await settle();
      if (fail) pending.reject({ response: { data: { message: 'stale error' } } });
      else pending.resolve({ content: 'stale', revision: 'stale', maxBytes: 7 });
      await settle();
      expect(page.state.fileDraft.value).toBe(abandon === 'route' ? 'current' : '');
      expect(page.state.fileRevision.value).toBe(abandon === 'route' ? 'current' : null);
      expect(page.state.fileMaxBytes.value).toBe(10485760);
      expect(page.state.fileEditorError.value).toBe('');
    }
  }
});

test('stale save success and failure cannot modify the next file or restore revoked contents', async () => {
  for (const abandon of ['route', 'auth', 'unmount']) {
    for (const fail of [false, true]) {
      const page = editor();
      await settle();
      page.state.fileDraft.value = 'old draft';
      const pending = deferred<{ revision: string; config?: any }>();
      page.controls.save = () => pending.promise;
      const saving = page.state.saveFileContents();
      if (abandon === 'route') {
        page.controls.read = async () => ({ content: 'new file', revision: 'new revision', maxBytes: 10485760 });
        page.route.params.configId = '12';
      } else if (abandon === 'auth') page.auth.user = null;
      else page.unmount();
      await settle();
      const expectedDraft = page.state.fileDraft.value;
      const expectedRevision = page.state.fileRevision.value;
      if (fail) pending.reject({ response: { status: 409 } });
      else pending.resolve({ revision: 'stale', config: { id: 11, serverId: 7 } });
      await saving;
      expect(page.state.fileDraft.value).toBe(expectedDraft);
      expect(page.state.fileRevision.value).toBe(expectedRevision);
      expect(page.state.fileEditorError.value).toBe('');
      expect(page.state.fileEditorStatus.value).toBe('');
      expect(page.state.fileConflict.value).toBe(false);
    }
  }
});

test('the default 10 MiB cap is restored before each route load and after a failed reload', async () => {
  const page = editor();
  expect(page.state.fileMaxBytes.value).toBe(10485760);
  await settle();
  expect(page.state.fileMaxBytes.value).toBe(65536);
  page.controls.read = async () => { throw new Error('offline'); };
  await page.state.reloadFileContents();
  expect(page.state.fileMaxBytes.value).toBe(10485760);
  expect(page.state.fileLimitLabel.value).toBe('10 MiB');
  const pending = deferred<any>();
  page.controls.metadata = () => pending.promise;
  page.route.params.configId = '12';
  expect(page.state.fileMaxBytes.value).toBe(10485760);
  expect(page.state.fileDraft.value).toBe('');
  expect(page.state.fileRevision.value).toBeNull();
  pending.resolve({ id: 7, name: 'Server', configs: [{ id: 12, serverId: 7 }] });
  await settle();
});

test('staff detail offers config editing through the nested modal route', async () => {
  const detail = parse(await Bun.file(new URL('../src/views/ServerDetailView.vue', import.meta.url)).text()).descriptor.template!.content;
  const links = detail.match(/<router-link\b[\s\S]*?<\/router-link>/g) ?? [];
  const editLinks = links.filter((link) => link.includes("name: 'server-config-edit'"));
  expect(editLinks).toHaveLength(1);
  expect(editLinks[0]).toContain('id: server.id, configId: config.id');
  expect(editLinks[0]).toMatch(/>\s*Edit\s*<\/router-link>/);
  expect(detail).toContain('v-for="config in configs"');
  expect(detail).toContain(':href="config.url"');
  expect(detail).toContain('Download');
  expect(detail).not.toContain('type="file"');
  expect(detail).not.toContain('Upload file');
  expect(detail).not.toContain('fileDraft');
  const navigation = await Bun.file(new URL('../src/config/navigation.ts', import.meta.url)).text();
  const registration = navigation.split('\n').find((line) => line.includes("path: '/servers/:id/configs/:configId/edit'"));
  expect(registration).toContain("name: 'server-config-edit'");
  expect(registration).toContain("import('../views/ServerConfigEditView.vue')");
  expect(registration).toContain('nav: false');
  expect(navigation).toContain("children: [{ path: 'configs/:configId/edit', name: editor.name, component: editor.component }]");
  expect(detail).toContain('<router-view />');
});
