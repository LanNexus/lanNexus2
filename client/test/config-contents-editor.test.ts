import { afterEach, describe, expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import { Compartment, EditorState, Text, Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from '@codemirror/commands';
import { HighlightStyle, language, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { autocompletion, CompletionContext } from '@codemirror/autocomplete';
import {
  configEditorLanguageExtension, configPlaceholderCompletion, detectConfigEditorLanguage, shouldUsePlainText,
  SYNTAX_MAX_CHARACTERS, SYNTAX_MAX_LINE_CHARACTERS,
} from '../src/utils/config-contents-editor';

describe('config filename languages', () => {
  test.each([
    ['settings.json', 'json'], ['settings.jsonc', 'json'], ['settings.yaml', 'yaml'],
    ['settings.yml', 'yaml'], ['settings.xml', 'xml'], ['server.cfg', 'properties'],
    ['server.ini', 'properties'], ['server.conf', 'properties'], ['settings.toml', 'toml'],
    ['app.properties', 'properties'], ['app.env', 'properties'], ['.env', 'properties'],
    ['.env.production', 'properties'], ['/configs/SERVER.YAML', 'yaml'],
    ['C:\\configs\\SERVER.CFG', 'properties'], ['.ENV.LOCAL', 'properties'],
    ['server.txt', 'plain'], ['server', 'plain'], ['', 'plain'], ['server.json.bak', 'plain'],
    ['folder.json/server', 'plain'], ['server.', 'plain'],
  ] as const)('%s selects %s', (filename, expected) => {
    expect(detectConfigEditorLanguage(filename)).toBe(expected);
  });

  test.each(['json', 'yaml', 'xml', 'properties', 'toml', 'plain'] as const)(
    '%s language extensions install without a DOM and never rewrite contents', selected => {
      const contents = 'invalid { config: "raw" } # keep comments\n';
      const state = EditorState.create({ doc: contents, extensions: configEditorLanguageExtension(selected) });
      expect(state.doc.toString()).toBe(contents);
      expect(state.facet(language) !== null).toBe(selected !== 'plain');
    },
  );
});

describe('config placeholder completion', () => {
  test('suggests normalized server names and preserves built-in names', () => {
    const state = EditorState.create({ doc: 'message={{' });
    const source = configPlaceholderCompletion(['Server List Message', 'Require Resource Pack', 'Server List Message', 'port']);
    const result = source(new CompletionContext(state, state.doc.length, false))!;
    expect(result.from).toBe(10);
    expect(result.options.map(option => option.label)).toEqual([
      'port', 'queryPort', 'ipAddress', 'maxPlayers', 'reconPort', 'reconPassword',
      'SERVER-LIST-MESSAGE', 'REQUIRE-RESOURCE-PACK',
    ]);
    expect(source(new CompletionContext(EditorState.create({ doc: 'message=' }), 8, false))).toBeNull();
  });

  test('inserts the alias without duplicating existing closing braces', () => {
    let state = EditorState.create({ doc: 'message={{SERVER}}' });
    const source = configPlaceholderCompletion(['Server List Message']);
    const result = source(new CompletionContext(state, 16, false))!;
    const option = result.options.find(item => item.label === 'SERVER-LIST-MESSAGE')!;
    const view = { state, dispatch(spec: TransactionSpec) { state = state.update(spec).state; } } as unknown as EditorView;
    if (typeof option.apply !== 'function') throw new Error('Expected completion handler');
    option.apply(view, option, result.from, 16);
    expect(state.doc.toString()).toBe('message={{SERVER-LIST-MESSAGE}}');
    expect(state.selection.main.head).toBe(state.doc.length);
  });

  test('uses exact keys when normalized names collide', () => {
    const state = EditorState.create({ doc: '{{' });
    const result = configPlaceholderCompletion(['Server Name', 'SERVER-NAME'])(new CompletionContext(state, 2, false))!;
    expect(result.options.slice(-2).map(option => option.label)).toEqual(['Server Name', 'SERVER-NAME']);
  });
});

function manyShortLines(length: number) {
  return ('x\n'.repeat(Math.floor(length / 2)) + (length % 2 ? 'x' : ''));
}

describe('highlighting safety budget', () => {
  test('keeps the documented UTF-16 thresholds separate from the UTF-8 save limit', () => {
    expect(SYNTAX_MAX_CHARACTERS).toBe(256 * 1024);
    expect(SYNTAX_MAX_LINE_CHARACTERS).toBe(20_000);
  });
  test.each([
    ['', false], ['x'.repeat(20_000), false], ['x'.repeat(20_001), true],
    [manyShortLines(256 * 1024), false], [manyShortLines(256 * 1024 + 1), true],
    ['é'.repeat(20_000), false], ['😀'.repeat(10_000), false], ['😀'.repeat(10_001), true],
    [('x'.repeat(20_000) + '\n').repeat(2), false],
    ['ok\n' + 'x'.repeat(20_001) + '\nshort', true],
  ])('string and CodeMirror Text agree for budget case %#', (contents, expected) => {
    expect(shouldUsePlainText(contents as string)).toBe(expected);
    expect(shouldUsePlainText(Text.of((contents as string).split('\n')))).toBe(expected);
  });
  test.each(['\n', '\r\n', '\r'])('line length resets at %j', newline => {
    expect(shouldUsePlainText('x'.repeat(20_000) + newline + 'x'.repeat(20_000))).toBe(false);
  });
});

const { descriptor } = parse(await Bun.file(new URL('../src/components/ConfigContentsEditor.vue', import.meta.url)).text());
const compiled = compileScript(descriptor, { id: 'config-contents-editor', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

// Only replace the DOM boundary. Transactions, language compartments, history and
// configuration facets are real CodeMirror state, driven by the SFC's own setup.
function editor(options: { modelValue?: string; filename?: string; disabled?: boolean; error?: string } = {}) {
  const props = Vue.reactive({ modelValue: '{"port":1234}', filename: 'server.json', disabled: false, error: '', placeholderKeys: [] as string[], id: 'contents', label: 'File contents', ...options });
  const mounted: (() => void)[] = [];
  const unmounted: (() => void)[] = [];
  const emitted: string[] = [];
  const themes: Parameters<typeof EditorView.theme>[0][] = [];
  let view!: StateView;
  class StateView {
    static theme(...args: Parameters<typeof EditorView.theme>) {
      themes.push(args[0]);
      return EditorView.theme(...args);
    }
    static editable = EditorView.editable;
    static contentAttributes = EditorView.contentAttributes;
    static updateListener = EditorView.updateListener;
    state: EditorState;
    resets = 0;
    destroyed = false;
    constructor(config: { state: EditorState }) { this.state = config.state; view = this; }
    dispatch = (input: Transaction | TransactionSpec) => {
      const transaction = input instanceof Transaction ? input : this.state.update(input);
      this.state = transaction.state;
      for (const listener of this.state.facet(EditorView.updateListener)) {
        listener({ docChanged: transaction.docChanged, state: this.state } as Parameters<typeof listener>[0]);
      }
    };
    setState(state: EditorState) { this.state = state; this.resets++; }
    destroy() { this.destroyed = true; }
  }
  const deps = {
    _defineComponent: Vue.defineComponent, computed: Vue.computed, ref: Vue.ref, watch: Vue.watch,
    onMounted: (fn: () => void) => mounted.push(fn), onBeforeUnmount: (fn: () => void) => unmounted.push(fn),
    Compartment, EditorState, EditorView: StateView, keymap, lineNumbers,
    defaultKeymap, history, historyKeymap, indentWithTab, HighlightStyle, syntaxHighlighting, tags,
    autocompletion, configEditorLanguageExtension, configPlaceholderCompletion, detectConfigEditorLanguage, shouldUsePlainText,
  };
  const component = new Function(...Object.keys(deps), `${javascript}\nreturn component;`)(...Object.values(deps));
  const scope = Vue.effectScope();
  const state = scope.run(() => component.setup(props, { expose() {}, emit: (event: string, value: string) => {
    expect(event).toBe('update:modelValue'); emitted.push(value);
  } }));
  state.host.value = {}; // The fake view never reads or writes DOM.
  for (const mount of mounted) mount();
  const unmount = () => { for (const fn of unmounted.splice(0)) fn(); scope.stop(); };
  cleanups.push(unmount);
  return { props, state, get view() { return view; }, emitted, unmount, themes };
}

test('adapter fills its bounded flex host and delegates scrolling to CodeMirror', () => {
  const page = editor();
  expect(page.themes).toEqual(expect.arrayContaining([expect.objectContaining({
    '&': expect.objectContaining({ height: '100%', minHeight: '0', backgroundColor: '#1b1d26', color: '#e6e6f0' }),
    '.cm-scroller': expect.objectContaining({ overflow: 'auto' }),
    '.cm-gutters': expect.objectContaining({ backgroundColor: '#242636' }),
    '.cm-tooltip.cm-tooltip-autocomplete': expect.objectContaining({ backgroundColor: '#242636', color: '#e6e6f0' }),
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': expect.objectContaining({ backgroundColor: '#8b6bd9', color: '#1b1d26' }),
  })]));
  const markup = descriptor.template!.content;
  // Quoted Tailwind arbitrary variants may contain a literal closing angle bracket.
  const divs = markup.match(/<div\b(?:"[^"]*"|'[^']*'|[^'">])*>/g) ?? [];
  const root = divs[0];
  const host = divs.find(tag => tag.includes('ref="host"'));
  for (const container of [root, host]) {
    const classes = container?.match(/class="([^"]*)"/)?.[1]?.split(/\s+/) ?? [];
    for (const utility of ['flex', 'flex-col', 'flex-1', 'min-h-0', 'min-w-0', 'overflow-hidden']) expect(classes).toContain(utility);
    expect(classes).not.toContain('h-full');
    expect(classes.some(value => /^(?:[\w-]+:)?(?:p[xytrblse]?|m[xytrblse]?)-/.test(value))).toBe(false);
  }
  expect(host).toContain('[&>.cm-editor]:flex-1');
});

test('visually hidden label still names the focusable editor and help and errors remain accessible', () => {
  const markup = descriptor.template!.content;
  const label = markup.match(/<label\b[^>]*>[\s\S]*?<\/label>/)?.[0];
  expect(label).toContain('class="sr-only"');
  expect(label).toContain(':id="`${id}-label`"');
  expect(label).toContain(':for="id"');
  expect(label).toContain('@click="view?.focus()"');
  expect(label).toContain('{{ label }}');
  expect(label).not.toContain('aria-hidden');
  expect(markup).toMatch(/<p\b[^>]*:id="helpId"[^>]*class="sr-only"[^>]*>Press Escape, then Tab or Shift\+Tab to leave the editor\.<\/p>/);
  expect(markup.match(/Press Escape/g)).toHaveLength(1);
  expect(markup).toMatch(/<p\b[^>]*v-if="fallback"[^>]*class="shrink-0 text-xs opacity-70">Syntax highlighting paused/);
  expect(markup).toMatch(/<p\b[^>]*v-if="error"[^>]*:id="errorId"[^>]*role="alert"/);
  const page = editor();
  expect(page.view.state.facet(EditorView.contentAttributes)).toEqual(expect.arrayContaining([expect.objectContaining({
    id: 'contents', 'aria-labelledby': 'contents-label', 'aria-describedby': 'contents-help',
    'aria-invalid': 'false', tabindex: '0',
  })]));
});

test('local edits emit exact model contents; v-model echoes retain selection and undo', async () => {
  const page = editor({ modelValue: 'port=1', filename: 'server.cfg' });
  page.view.dispatch({ changes: { from: 6, insert: '2' }, selection: { anchor: 7 } });
  expect(page.emitted).toEqual(['port=12']);
  page.props.modelValue = page.emitted[0]!;
  await Vue.nextTick();
  expect(page.view.resets).toBe(0);
  expect(page.view.state.selection.main.head).toBe(7);
  expect(undo(page.view)).toBe(true);
  expect(page.view.state.doc.toString()).toBe('port=1');
  expect(page.emitted.at(-1)).toBe('port=1');
  expect(redo(page.view)).toBe(true);
  expect(page.view.state.doc.toString()).toBe('port=12');
});

test('external file reload replaces the document without emitting or undoing into the previous file', async () => {
  const page = editor({ modelValue: 'old' });
  page.view.dispatch({ changes: { from: 3, insert: ' draft' } });
  page.props.modelValue = 'new\nfile\n';
  await Vue.nextTick();
  expect(page.view.state.doc.toString()).toBe('new\nfile\n');
  expect(page.emitted).toEqual(['old draft']);
  expect(undo(page.view)).toBe(false);
  page.view.dispatch({ changes: { from: 0, insert: '#' } });
  expect(undo(page.view)).toBe(true);
  expect(page.view.state.doc.toString()).toBe('new\nfile\n');
});

test.each(['line', 'document'])('crossing the %s budget disables syntax in the edit transaction and undo restores it', budget => {
  const original = budget === 'line' ? 'x'.repeat(20_000) : manyShortLines(256 * 1024);
  const page = editor({ modelValue: original });
  expect(page.view.state.facet(language)).not.toBeNull();
  page.view.dispatch({ changes: { from: original.length, insert: 'x' }, selection: { anchor: original.length + 1 } });
  expect(page.view.state.facet(language)).toBeNull();
  expect(page.state.fallback.value).toBe(true);
  expect(page.view.state.selection.main.head).toBe(original.length + 1);
  expect(page.emitted.at(-1)).toBe(original + 'x');
  expect(undo(page.view)).toBe(true);
  expect(page.view.state.doc.toString()).toBe(original);
  expect(page.view.state.facet(language)).not.toBeNull();
  expect(page.state.fallback.value).toBe(false);
  expect(redo(page.view)).toBe(true);
  expect(page.view.state.facet(language)).toBeNull();
});

test('filename changes reconfigure syntax without altering content, selection or history', async () => {
  const page = editor({ filename: 'unknown', modelValue: 'port=1' });
  expect(page.view.state.facet(language)).toBeNull();
  page.view.dispatch({ changes: { from: 6, insert: '2' }, selection: { anchor: 7 } });
  page.props.filename = 'server.YAML';
  await Vue.nextTick();
  expect(page.view.state.facet(language)?.name).toBe('yaml');
  expect(page.view.state.selection.main.head).toBe(7);
  expect(page.view.state.doc.toString()).toBe('port=12');
  page.props.filename = 'unknown';
  await Vue.nextTick();
  expect(page.view.state.facet(language)).toBeNull();
  expect(undo(page.view)).toBe(true);
  expect(page.view.state.doc.toString()).toBe('port=1');
});

test('oversized initial loads and filename changes stay plain until contents shrink', async () => {
  const page = editor({ modelValue: 'x'.repeat(20_001) });
  expect(page.view.state.facet(language)).toBeNull();
  page.props.filename = 'server.xml';
  await Vue.nextTick();
  expect(page.view.state.facet(language)).toBeNull();
  page.view.dispatch({ changes: { from: 0, to: page.view.state.doc.length, insert: '<server />' } });
  expect(page.view.state.facet(language)?.name).toBe('xml');
  expect(page.state.fallback.value).toBe(false);
});

test('disabled and error changes reconfigure readonly, editing and accessible names without resetting undo', async () => {
  const page = editor({ disabled: true });
  expect(page.view.state.readOnly).toBe(true);
  expect(page.view.state.facet(EditorView.editable)).toBe(false);
  page.props.disabled = false;
  await Vue.nextTick();
  expect(page.view.state.readOnly).toBe(false);
  expect(page.view.state.facet(EditorView.editable)).toBe(true);
  page.view.dispatch({ changes: { from: 0, insert: ' ' } });
  page.props.disabled = true;
  page.props.id = 'other-contents';
  page.props.error = 'Too large';
  await Vue.nextTick();
  expect(page.view.state.readOnly).toBe(true);
  expect(page.view.state.facet(EditorView.editable)).toBe(false);
  expect(page.view.state.facet(EditorView.contentAttributes)).toEqual(expect.arrayContaining([expect.objectContaining({
    id: 'other-contents', 'aria-labelledby': 'other-contents-label',
    'aria-describedby': 'other-contents-help other-contents-error', 'aria-invalid': 'true', 'aria-readonly': 'true',
  })]));
  expect(page.emitted).toEqual([' {"port":1234}']);
  page.props.disabled = false;
  page.props.error = '';
  await Vue.nextTick();
  expect(undo(page.view)).toBe(true);
  expect(page.view.state.doc.toString()).toBe('{"port":1234}');
  page.unmount();
  expect(page.view.destroyed).toBe(true);
});
