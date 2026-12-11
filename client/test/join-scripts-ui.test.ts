import { expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, ref } from 'vue';
import { getLaunchVariables, validateWorkspaceOperation } from '../src/blocky/operation-context';

const source = await Bun.file(new URL('../src/components/RunScripts.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'join-scripts-ui', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');

function editor(props: Record<string, unknown>) {
  const events: { event: string; value: Record<string, unknown> }[] = [];
  const body = { style: { overflow: 'auto' }, classList: { add() {}, remove() {} } };
  let cleanup = () => {};
  const component = new Function('_defineComponent', 'ref', 'computed', 'onMounted', 'onBeforeUnmount',
    'BlocklyEditor', 'validateWorkspaceOperation', 'getLaunchVariables', 'document', `${javascript}\nreturn component;`)(
    defineComponent, ref, computed, () => {}, (callback: () => void) => { cleanup = callback; },
    {}, validateWorkspaceOperation, getLaunchVariables, { body, removeEventListener() {} },
  );
  const state = component.setup(props, { expose() {}, emit(event: string, value: Record<string, unknown>) {
    events.push({ event, value });
  } });
  return { state, events, body, cleanup: () => cleanup() };
}

test('only explicit game target gets Join after Play and includes its pair in emissions', () => {
  const game = editor({ scriptTarget: 'game', join: 'savedJoin();' });
  expect(game.state.tabs.value.map((tab: { key: string }) => tab.key)).toEqual(['install', 'uninstall', 'prePlay', 'play', 'join', 'stop', 'query']);
  game.state.onBlocklyChange('install();', {});
  expect(game.events[0]!.value.join).toBe('savedJoin();');
  expect(game.events[1]!.value).toHaveProperty('join');
  for (const props of [{}, { editorType: 'server' }, { scriptTarget: 'server', prePlay: 'ignored();', prePlayBlockly: { unsafe: true }, join: 'ignored();', joinBlockly: { unsafe: true } }]) {
    const server = editor(props);
    expect(server.state.tabs.value).toHaveLength(5);
    server.state.onBlocklyChange('install();', {});
    for (const event of server.events) {
      expect(event.value).not.toHaveProperty('join');
      expect(event.value).not.toHaveProperty('prePlay');
    }
  }
});

test('Before Launch flush updates context for both launch tabs without rewriting their saved JavaScript', () => {
  const workspace = { blocks: { blocks: [{ type: 'start_block', next: { block: { type: 'set_variable', fields: { VAR_NAME: 'PROFILE' } } } }] } };
  const game = editor({ scriptTarget: 'game', play: 'savedPlay();', join: 'savedJoin();' });
  game.state.handleTabSelect('prePlay');
  game.state.toggleFullscreen();
  game.state.editorRef.value = { flush: () => ({ code: 'let PROFILE = "prepared";', state: workspace }) };
  game.state.handleTabSelect('play');
  game.state.editorRef.value = null;
  expect(game.state.launchVariables.value).toEqual(['PROFILE']);
  expect(game.state.isFullscreen.value).toBe(true);
  game.state.handleTabSelect('join');
  expect(game.state.launchVariables.value).toEqual(['PROFILE']);
  expect(game.state.scripts.value).toMatchObject({ prePlay: 'let PROFILE = "prepared";', play: 'savedPlay();', join: 'savedJoin();' });
  game.state.blocklyState.value.prePlay = {};
  expect(game.state.launchVariables.value).toEqual([]);
  expect(game.state.scripts.value.play).toBe('savedPlay();');
  game.cleanup();
});

test('invalid Before Launch drafts can be opened and left but block save until repaired', () => {
  const invalid = { blocks: { blocks: [{ type: 'get_or_start_server' }] } };
  const game = editor({ scriptTarget: 'game', prePlay: 'savedHook();', prePlayBlockly: invalid });
  game.state.handleTabSelect('prePlay');
  expect(game.state.validationError.value).toContain('Before Launch');
  game.state.editorRef.value = { getState: () => invalid, flush() { throw new Error('Before Launch cannot contain acquisition'); } };
  game.state.handleTabSelect('play');
  expect(game.state.activeTab.value).toBe('play');
  expect(game.state.scripts.value.prePlay).toBe('savedHook();');
  game.state.editorRef.value = null;
  expect(() => game.state.flushActiveTab()).toThrow('Before Launch');
  game.state.handleTabSelect('prePlay');
  game.state.editorRef.value = { flush: () => ({ code: 'fixed();', state: {} }) };
  expect(() => game.state.flushActiveTab()).not.toThrow();
  expect(game.state.scripts.value.prePlay).toBe('fixed();');
});

test('tab flush persists pending Join edits and unchanged switches preserve JavaScript', () => {
  const workspace = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block' }] } };
  const game = editor({ scriptTarget: 'game', play: 'savedPlay();', join: 'savedJoin();', joinBlockly: workspace });
  game.state.handleTabSelect('join');
  game.state.editorRef.value = { flush: () => ({ code: 'savedJoin();', state: workspace }) };
  game.state.handleTabSelect('play');
  expect(game.events).toHaveLength(0);
  game.state.editorRef.value = null;
  game.state.handleTabSelect('join');
  game.state.editorRef.value = { flush: () => ({ code: 'editedJoin();', state: { blocks: {} } }) };
  game.state.handleTabSelect('stop');
  expect(game.events[0]!.value).toMatchObject({ join: 'editedJoin();', play: 'savedPlay();' });
});

test('fullscreen survives Join tab changes and restores scrolling on escape or unmount', () => {
  const game = editor({ scriptTarget: 'game' });
  game.state.toggleFullscreen();
  game.state.handleTabSelect('join');
  expect(game.state.isFullscreen.value).toBe(true);
  expect(game.body.style.overflow).toBe('hidden');
  game.state.onKeydown({ key: 'Escape', preventDefault() {} });
  expect(game.body.style.overflow).toBe('auto');
  game.state.toggleFullscreen();
  game.cleanup();
  expect(game.body.style.overflow).toBe('auto');
});

test('leaving invalid Join preserves the workspace draft and raw script with a visible error', () => {
  const initial = { blocks: { blocks: [{ type: 'get_or_start_server' }] } };
  const draft = { blocks: { blocks: [{ type: 'get_or_start_server', id: 'draft' }] } };
  const game = editor({ scriptTarget: 'game', join: 'savedRawJoin();', joinBlockly: initial });
  game.state.handleTabSelect('join');
  expect(game.state.activeTab.value).toBe('join');
  game.state.editorRef.value = {
    getState: () => draft,
    flush() { throw new Error('Join Server workspaces cannot contain Get or Start Server blocks'); },
  };
  game.state.handleTabSelect('play');
  expect(game.state.activeTab.value).toBe('play');
  expect(game.state.validationError.value).toContain('cannot contain');
  expect(game.state.blocklyState.value.join).toEqual(draft);
  expect(game.state.scripts.value.join).toBe('savedRawJoin();');
  expect(game.events).toEqual([{ event: 'update:blockly', value: game.state.blocklyState.value }]);
  game.state.editorRef.value = null;
  expect(() => game.state.flushActiveTab()).toThrow('cannot contain');
  game.state.handleTabSelect('join');
  expect(game.state.activeTab.value).toBe('join');
  expect(game.state.blocklyState.value.join).toEqual(draft);
});

test('an invalid imported Join can be opened from Install, repaired, and flushed for save', () => {
  const game = editor({ scriptTarget: 'game', joinBlockly: { blocks: { blocks: [{ type: 'get_or_start_server' }] } } });
  expect(game.state.activeTab.value).toBe('install');
  game.state.editorRef.value = { flush: () => ({ code: '', state: {} }) };
  game.state.handleTabSelect('join');
  expect(game.state.activeTab.value).toBe('join');
  expect(game.state.validationError.value).toContain('cannot contain');
  game.state.editorRef.value = { flush: () => ({ code: 'forbidden();', state: game.state.blocklyState.value.join }) };
  expect(() => game.state.flushActiveTab()).toThrow('cannot contain');
  game.state.editorRef.value = { flush: () => ({ code: 'corrected();', state: {} }) };
  expect(() => game.state.flushActiveTab()).not.toThrow();
  expect(game.state.blocklyState.value.join).toEqual({});
  expect(game.events[0]!.value.join).toBe('corrected();');
  game.state.handleTabSelect('play');
  expect(game.state.activeTab.value).toBe('play');
  expect(game.state.validationError.value).toBe('');
  expect(() => game.state.flushActiveTab()).not.toThrow();
});