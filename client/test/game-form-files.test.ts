import { beforeEach, expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useGamesStore } from '../src/stores/games';
import { DEFAULT_SERVER_CONFIGS, validateWorkspaceOperation } from '../src/blocky';
import { getGameLaunchCommand } from '../src/api/games';

// Exercise the actual SFC setup and submit handler without rendering its Blockly
// and artwork children. Only child views are stand-ins; Vue and the store are real.
const source = await Bun.file(new URL('../src/components/GameForm.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'game-form-files', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');
const component = new Function(
  '_defineComponent', 'ref', 'computed', 'useGamesStore', 'DEFAULT_SERVER_CONFIGS',
  'ArtworkPicker', 'FormField', 'RunScripts', 'LibraryFileAttachments', 'validateWorkspaceOperation', 'getGameLaunchCommand',
  `${javascript}\nreturn component;`,
)(defineComponent, ref, computed, useGamesStore, DEFAULT_SERVER_CONFIGS, {}, {}, {}, {}, validateWorkspaceOperation, getGameLaunchCommand);

const fields = ['archive', 'icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const;
beforeEach(() => setActivePinia(createPinia()));

function form(game?: Record<string, unknown>) {
  let payload: Record<string, unknown> = {};
  const state = component.setup({ game }, {
    expose() {},
    emit(event: string, value: Record<string, unknown>) {
      if (event === 'submit') payload = value;
    },
  });
  return {
    state,
    submit() {
      state.onSubmit();
      // The wire format must preserve null and discard undefined.
      return JSON.parse(JSON.stringify(payload));
    },
  };
}

test.each(['archive', 'custom'])('%s game type is selectable and stays lowercase on create and edit', (type) => {
  const creator = form();
  const option = creator.state.GAME_TYPES.find(({ value }: { value: string }) => value === type);
  expect(option).toEqual({ value: type, label: type });
  creator.state.form.value.type = option.value;
  expect(creator.submit().type).toBe(type);
  expect(form({ type }).submit().type).toBe(type);
});

test.each(['FPS', 'archive', 'custom', 'Legacy Arena'])('unchanged archive edits preserve stored classification %s rather than compatibility Custom', (storedType) => {
  const archive = '/uploads/games/archives/game.zip';
  const editor = form({ name: 'Before', type: 'Custom', storedType, archive });
  expect(editor.state.form.value.type).toBe(storedType);
  expect(editor.state.gameTypeOptions.value.filter(({ value }: { value: string }) => value === storedType))
    .toEqual([{ value: storedType, label: storedType }]);
  editor.state.form.value.name = 'After';
  const payload = editor.submit();
  expect(payload).toMatchObject({ name: 'After', type: storedType, archive });
  expect(payload).not.toHaveProperty('storedType');
});

test('an explicit type change overrides storedType without changing archive or platform', () => {
  const archive = '/uploads/games/archives/game.zip';
  const editor = form({ type: 'Custom', storedType: 'Legacy Arena', archive, platform: 'steam' });
  editor.state.form.value.type = 'RPG';
  expect(editor.submit()).toMatchObject({ type: 'RPG', archive, platform: 'steam' });
  expect(editor.submit()).not.toHaveProperty('storedType');
});

test.each(['FPS', 'custom', 'Custom', 'Legacy Arena'])('legacy responses without storedType fall back to %s without guessing from the archive', (type) => {
  const editor = form({ type, archive: '/uploads/games/archives/game.zip' });
  expect(editor.state.gameTypeOptions.value).toContainEqual({ value: type, label: type });
  expect(editor.submit().type).toBe(type);
  editor.state.removeArchive();
  expect(editor.submit()).toMatchObject({ type, archive: null });
});

test('removing the archive preserves stored classification, and subsequent script-only edits retain it', () => {
  const editor = form({ type: 'Custom', storedType: 'FPS', archive: '/uploads/games/archives/game.zip' });
  editor.state.removeArchive();
  expect(editor.submit()).toMatchObject({ type: 'FPS', archive: null });
  const reopened = form({ type: 'FPS', storedType: 'FPS', archive: null });
  reopened.state.scripts.value.play = 'await run(executable);';
  expect(reopened.submit()).toMatchObject({ type: 'FPS', play: 'await run(executable);' });
  expect(reopened.submit()).not.toHaveProperty('archive');
});

test('an explicitly empty stored classification is not replaced by compatibility type', () => {
  expect(form({ type: 'Custom', storedType: '' }).submit().type).toBe('');
});

test('new and legacy games default Platform to archive without changing Type', () => {
  for (const game of [undefined, { type: 'custom' }, { type: 'FPS', steamAppId: '730' }]) {
    const editor = form(game);
    expect(editor.state.form.value.platform).toBe('archive');
    expect(editor.submit()).toMatchObject({ platform: 'archive', type: game?.type ?? '' });
  }
});

test('editing Steam preserves its selection and changing Platform leaves Type and archive intact', () => {
  const editor = form({ type: 'custom', platform: 'steam', archive: '/uploads/games/archives/game.zip' });
  expect(editor.state.form.value.platform).toBe('steam');
  expect(editor.submit()).toMatchObject({ platform: 'steam', type: 'custom' });
  editor.state.form.value.platform = 'archive';
  expect(editor.submit()).toMatchObject({ platform: 'archive', type: 'custom', archive: '/uploads/games/archives/game.zip' });
  editor.state.form.value.type = 'archive';
  editor.state.form.value.platform = 'steam';
  expect(editor.submit()).toMatchObject({ platform: 'steam', type: 'archive' });
});

test('platform defaults to archive for new and legacy games independently of type', () => {
  expect(form().submit().platform).toBe('archive');
  expect(form({ type: 'custom' }).submit()).toMatchObject({ type: 'custom', platform: 'archive' });
});

test.each(['steam', 'archive'])('platform %s is initialized and submitted explicitly', (platform) => {
  const editor = form({ type: 'archive', platform });
  expect(editor.state.form.value.platform).toBe(platform);
  expect(editor.submit()).toMatchObject({ type: 'archive', platform });
  const creator = form();
  creator.state.form.value.platform = platform;
  expect(creator.submit().platform).toBe(platform);
});

test('removing saved archive and every artwork field sends explicit null', () => {
  const saved = Object.fromEntries(fields.map((field) => [field, `/uploads/games/${field}.png`]));
  const editor = form(saved);
  expect(editor.submit()).toMatchObject(saved);
  editor.state.removeArchive();
  for (const field of fields.slice(1)) editor.state.removeImage(field);
  expect(editor.submit()).toMatchObject(Object.fromEntries(fields.map((field) => [field, null])));
});

test('initially empty create and edit fields are omitted, including upload then remove', () => {
  for (const game of [undefined, { icon: null, archive: null }]) {
    const editor = form(game);
    editor.state.archiveUrl.value = '/uploads/games/archives/new.zip';
    editor.state.imageUrls.value.icon = '/uploads/games/new.png';
    expect(editor.submit()).toMatchObject({ archive: '/uploads/games/archives/new.zip', icon: '/uploads/games/new.png' });
    editor.state.removeArchive();
    editor.state.removeImage('icon');
    const payload = editor.submit();
    for (const field of fields) expect(payload).not.toHaveProperty(field);
  }
});

test('Join pair saves, reopens unchanged, flushes pending edits and clears explicitly', () => {
  const workspace = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block' }] } };
  const editor = form({ join: 'trustedSavedJoin();', joinBlockly: workspace, play: 'playOnly();' });
  const saved = editor.submit();
  expect(saved).toMatchObject({ join: 'trustedSavedJoin();', joinBlockly: workspace, play: 'playOnly();' });
  expect(form(saved).submit()).toMatchObject(saved);
  editor.state.runScriptsRef.value = { flush() {
    editor.state.scripts.value.join = 'pendingJoin();';
  } };
  expect(editor.submit().join).toBe('pendingJoin();');
  editor.state.runScriptsRef.value = { flush() {
    editor.state.scripts.value.join = '';
    editor.state.blockly.value.join = {};
  } };
  expect(editor.submit()).toMatchObject({ join: null, joinBlockly: null });
});

test('Join form refuses nested disabled acquisition blocks but trusts raw JavaScript', () => {
  const editor = form({ join: 'await getOrStartServer();', joinBlockly: null });
  expect(editor.submit().join).toBe('await getOrStartServer();');
  editor.state.blockly.value.join = { blocks: { blocks: [{ type: 'start_block', next: {
    block: { type: 'get_or_start_server', enabled: false },
  } }] } };
  editor.state.scripts.value.join = 'mustNotSubmit();';
  expect(editor.submit().join).not.toBe('mustNotSubmit();');
  expect(editor.state.scriptError.value).toContain('cannot contain');
});

test('raw launch command presence wins over runtime scripts, including null and blank', () => {
  for (const raw of [null, '', 'launchOnly();']) {
    const editor = form({ prePlay: 'prepare();', play: 'prepare(); launchOnly();', join: 'prepare(); joinOnly();', playCommand: raw, joinCommand: raw });
    const payload = editor.submit();
    expect(payload).toMatchObject({ prePlay: 'prepare();', play: raw || null, join: raw || null });
    expect(payload).not.toHaveProperty('playCommand');
    expect(payload).not.toHaveProperty('joinCommand');
    expect(form(payload).submit()).toEqual(payload);
  }
});

test('Before Launch pair is preserved unchanged, flushes pending edits and clears explicitly', () => {
  const workspace = { blocks: { blocks: [{ type: 'start_block' }] } };
  const editor = form({ prePlay: 'trustedHook();', prePlayBlockly: workspace });
  expect(editor.submit()).toMatchObject({ prePlay: 'trustedHook();', prePlayBlockly: workspace });
  editor.state.runScriptsRef.value = { flush() {
    editor.state.scripts.value.prePlay = '';
    editor.state.blockly.value.prePlay = {};
  } };
  expect(editor.submit()).toMatchObject({ prePlay: null, prePlayBlockly: null });
});

test('Before Launch form validates nested acquisition without restricting raw trusted code', () => {
  const editor = form({ prePlay: 'await getOrStartServer();' });
  expect(editor.submit().prePlay).toBe('await getOrStartServer();');
  editor.state.blockly.value.prePlay = { inputs: { VALUE: { shadow: { type: 'get_or_start_server' } } } };
  editor.state.scripts.value.prePlay = 'invalidDraft();';
  expect(editor.submit().prePlay).not.toBe('invalidDraft();');
  expect(editor.state.scriptError.value).toContain('Before Launch');
});
