import { beforeEach, expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useGamesStore } from '../src/stores/games';
import { DEFAULT_SERVER_CONFIGS } from '../src/blocky';

// Exercise the actual SFC setup and submit handler without rendering its Blockly
// and artwork children. Only child views are stand-ins; Vue and the store are real.
const source = await Bun.file(new URL('../src/components/GameForm.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'game-form-files', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');
const component = new Function(
  '_defineComponent', 'ref', 'computed', 'useGamesStore', 'DEFAULT_SERVER_CONFIGS',
  'ArtworkPicker', 'FormField', 'RunScripts', 'LibraryFileAttachments',
  `${javascript}\nreturn component;`,
)(defineComponent, ref, computed, useGamesStore, DEFAULT_SERVER_CONFIGS, {}, {}, {}, {});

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
