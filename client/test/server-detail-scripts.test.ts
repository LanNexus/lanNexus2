import { expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import { computed, defineAsyncComponent, defineComponent, effectScope, reactive, ref } from 'vue';
import { getLaunchVariables } from '../src/blocky';
import { getGameLaunchCommand } from '../src/api/games';
import { combinedLaunchWorkspace } from '../src/utils/launch-preview';

const source = await Bun.file(new URL('../src/views/ServerDetailView.vue', import.meta.url)).text();
const { descriptor } = parse(source);

test('server detail exposes the script preview to admins with built-in agent defaults', async () => {
  expect(descriptor.template!.content).toMatch(/<RunScriptPreviews\s+v-if="isAdmin"[\s\S]*?\bshow-agent-defaults\b/);
  const preview = await Bun.file(new URL('../src/components/RunScriptPreviews.vue', import.meta.url)).text();
  expect(preview).toContain('Server scripts only; game client scripts are not inherited.');
  expect(preview).toContain('Uses built-in agent default');
  expect(preview).toContain('read-only');
});

test('advanced switches each preview between Blockly and its saved code', async () => {
  const source = await Bun.file(new URL('../src/components/RunScriptPreviews.vue', import.meta.url)).text();
  const { descriptor } = parse(source);
  const compiled = compileScript(descriptor, { id: 'script-previews', genDefaultAs: 'component' });
  const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
    .replace(/^import .*? from .*?;?\s*$/gm, '');
  const component = new Function('_defineComponent', 'computed', 'defineAsyncComponent', 'onBeforeUnmount', 'onMounted', 'ref', 'Code2', 'Maximize2', 'Minimize2', 'getLaunchVariables', 'getGameLaunchCommand', 'combinedLaunchWorkspace',
    `${javascript}\nreturn component;`)(defineComponent, computed, defineAsyncComponent, () => {}, () => {}, ref, {}, {}, {}, getLaunchVariables, getGameLaunchCommand, combinedLaunchWorkspace);
  const workspace = { blocks: { blocks: [{ type: 'example' }] } };
  const record = reactive({
    install: 'saved install code', installBlockly: workspace,
    uninstall: 'saved uninstall code', uninstallBlockly: null,
    play: null, playBlockly: null, stop: null, stopBlockly: null, query: null, queryBlockly: null,
  });
  const scope = effectScope();
  try {
    const state = scope.run(() => component.setup({ record }, { expose() {} }));
    expect(state.previews.value.map((preview: { code: string }) => preview.code)).toEqual([
      'saved install code', 'saved uninstall code',
    ]);
    state.toggleCode('install');
    state.toggleCode('uninstall');
    expect(state.expandedScripts.value).toEqual(['install', 'uninstall']);
    state.toggleCode('install');
    expect(state.expandedScripts.value).toEqual(['uninstall']);
    expect(descriptor.template!.content).toContain('v-show="!expandedScripts.includes(preview.key)"');
    expect(descriptor.template!.content).toContain(':code="preview.code"');
    expect(descriptor.template!.content).toContain(':visible="!expandedScripts.includes(preview.key)"');
    expect(descriptor.template!.content).toContain(':disabled="fullscreenScript !== preview.key"');
    Object.assign(record, { prePlay: 'prepare();', prePlayBlockly: workspace,
      play: 'prepare(); runtimePlay();', playCommand: 'rawPlay();',
      join: 'prepare(); runtimeJoin();', joinCommand: null });
    const game = scope.run(() => component.setup({ record, includeJoin: true }, { expose() {} }));
    expect(game.previews.value.map((preview: { key: string }) => preview.key)).toEqual(['install', 'uninstall', 'prePlay', 'play']);
    game.setFullScript('play', true);
    expect(game.previews.value.find((preview: { key: string }) => preview.key === 'play').code).toBe('prepare(); runtimePlay();');
    game.setFullScript('play', false);
    expect(game.previews.value.find((preview: { key: string }) => preview.key === 'play').code).toBe('rawPlay();');
    Object.assign(record, { joinCommand: 'rawJoin();', joinBlockly: workspace });
    game.setFullScript('join', true);
    expect(game.previews.value.find((preview: { key: string }) => preview.key === 'join').code).toBe('prepare(); runtimeJoin();');
    game.toggleCode('join');
    game.setFullScript('join', false);
    expect(game.expandedScripts.value).toContain('join');
    expect(game.previews.value.find((preview: { key: string }) => preview.key === 'join').code).toBe('rawJoin();');
    game.toggleCode('join');
    expect(game.expandedScripts.value).not.toContain('join');
    expect(game.previews.value.map((preview: { key: string }) => preview.key)).toEqual(['install', 'uninstall', 'prePlay', 'play', 'join']);
    expect(state.previews.value.every((preview: { canShowFull: boolean }) => !preview.canShowFull)).toBe(true);
    expect(game.previews.value.find((preview: { key: string }) => preview.key === 'play').code).toBe('rawPlay();');
    expect(state.previews.value.map((preview: { key: string }) => preview.key)).not.toContain('prePlay');
    expect(state.previews.value.find((preview: { key: string }) => preview.key === 'play').code).toBe('prepare(); runtimePlay();');
  } finally {
    scope.stop();
  }
});

test('script code viewer is read-only and uses JavaScript highlighting', async () => {
  const source = await Bun.file(new URL('../src/components/ScriptCodePreview.vue', import.meta.url)).text();
  expect(source).toContain('EditorState.readOnly.of(true)');
  expect(source).toContain('EditorView.editable.of(false)');
  expect(source).toContain('StreamLanguage.define(javascript)');
  expect(source).toContain("backgroundColor: '#282a36'");
});
