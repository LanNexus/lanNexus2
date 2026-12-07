import { expect, test } from 'bun:test';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, nextTick, reactive, ref, watch } from 'vue';
import { configFingerprint, configTypeOptions, parseDropdownOptions, resolveConfigFields, validateConfigFields } from '../src/utils/server-config';
import type { ServerConfigField } from '../src/api/servers';
import { formatBytes } from '../src/utils/format';
import { buildServerUpdatePayload, hasServerUpdateChanges, scriptOperations } from '../src/utils/server-update-diff';
import type { ServerFormSnapshot } from '../src/utils/server-update-diff';

const source = await Bun.file(new URL('../src/views/ServerFormView.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'server-form-config', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');

test('dropdown editor renders inside its field row', () => {
  const template = compileTemplate({
    id: 'server-form-config',
    filename: 'ServerFormView.vue',
    source: descriptor.template!.content,
    compilerOptions: { bindingMetadata: compiled.bindings, isTS: true },
  });
  expect(template.errors).toEqual([]);
  expect(template.code).toContain("row.type === 'dropdown'");
  expect(template.code).not.toMatch(/_ctx\.(row|option)\b/);
});

test('save bar is hidden only on the server edit files tab', () => {
  expect(descriptor.template!.content).toMatch(/v-if="!isEdit \|\| activeTab !== 'files'" class="sticky bottom-0/);
});

test('library-file appears as a field type and saves as a simple definition', async () => {
  const form = editor();
  const row = { id: 1, key: 'tools', type: 'text', options: [] as never[] };
  form.state.configRows.value.push(row);
  form.state.changeConfigType(row, 'library-file');
  await form.state.save();
  expect(configTypeOptions.some(option => option.value === 'library-file')).toBe(true);
  expect(form.updates.at(-1)?.payload.serverConfigFields).toEqual([{ key: 'tools', type: 'library-file' }]);
});

function editor(config: Record<string, unknown> | null = null, fields: ServerConfigField[] | null = null) {
  const updates: { id: number; payload: Record<string, unknown> }[] = [];
  const creates: Record<string, unknown>[] = [];
  const archiveUploads: { id: number; file: File }[] = [];
  const archiveRemovals: number[] = [];
  const uploads: { id: number; file: File; name?: string; description?: string }[] = [];
  const deletions: { id: number; configId: number }[] = [];
  const controls = { upload: async () => {}, delete: async () => {}, confirm: true };
  let detailReadToken = 0;
  const route = reactive<{ name: string; params: { id?: string } }>({ name: 'server-edit', params: { id: '7' } });
  const store = reactive({
    configs: [{ id: 11, serverId: 7, name: 'server.cfg', url: '/server.cfg' }],
    current: { id: 7, name: 'Dedicated server', gameId: 'game', agentId: null, autoStart: false, configs: [], archive: null, serverConfig: config, serverConfigFields: fields },
    async fetchServer(_id: number) { detailReadToken++; return null; },
    getDetailReadToken() { return detailReadToken; },
    invalidateDetailReads(token?: number) { if (token === undefined || token === detailReadToken) detailReadToken++; },
    async updateServer(id: number, payload: Record<string, unknown>) { updates.push({ id, payload: JSON.parse(JSON.stringify(payload)) }); },
    async createServer(payload: Record<string, unknown>) { creates.push(JSON.parse(JSON.stringify(payload))); return { id: 8 }; },
    async uploadArchive(id: number, file: File) { archiveUploads.push({ id, file }); return { archive: '/uploaded.zip' }; },
    async removeArchive(id: number) { archiveRemovals.push(id); return { archive: null }; },
    async uploadConfig(id: number, file: File, name?: string, description?: string) {
      uploads.push({ id, file, name, description });
      await controls.upload();
      store.configs.push({ id: 12, serverId: id, name: name || file.name, url: '/uploaded.cfg' });
    },
    async deleteConfig(id: number, configId: number) {
      deletions.push({ id, configId });
      await controls.delete();
      store.configs = store.configs.filter((file) => file.id !== configId);
    },
  });
  const deps = {
    _defineComponent: defineComponent, ref, computed, onMounted: () => {}, onUnmounted: () => {}, watch, nextTick,
    onBeforeRouteLeave: () => {}, onBeforeRouteUpdate: () => {},
    useRouter: () => ({ push() {}, replace() {} }), useRoute: () => route,
    useServersStore: () => store, useAuthStore: () => ({ user: { role: 'admin' } }),
    listGames: () => {}, listAgents: () => {}, PageLayout: {}, FormField: {}, RunScripts: {}, LibraryFileAttachments: {}, RconSettings: {}, ServerScriptReview: {},
    configTypeOptions, parseDropdownOptions, resolveConfigFields, validateConfigFields, configFingerprint, formatBytes, confirm: () => controls.confirm,
    buildServerUpdatePayload, hasServerUpdateChanges, scriptOperations,
  };
  const component = new Function(...Object.keys(deps), `${javascript}\nreturn component;`)(...Object.values(deps));
  const state = component.setup({}, { expose() {} });
  state.applyServer(store.current);
  return { state, updates, creates, archiveUploads, archiveRemovals, route, store, uploads, deletions, controls };
}

test('editing dropdown options tracks changes and saves labels and typed values without rewriting runtime values', async () => {
  const form = editor({ Mode: 0 }, [{ key: 'Mode', type: 'dropdown', options: [{ name: 'Free-for-all', value: 0 }] }]);
  const row = form.state.configRows.value[0];
  expect(form.state.configDirty.value).toBe(false);
  form.state.addDropdownOption(row);
  Object.assign(row.options[1], { name: 'Capture the Flag', type: 'number', raw: '0' });
  expect(form.state.configDirty.value).toBe(true);
  await form.state.save();
  expect(form.updates).toHaveLength(0);
  expect(form.state.configErrors.value[row.id]?.options).toMatch(/unique/);
  row.options[1].raw = '4';
  await form.state.save();
  expect(form.updates[0]?.payload).not.toHaveProperty('serverConfig');
  expect(form.updates[0]?.payload.serverConfigFields).toEqual([{ key: 'Mode', type: 'dropdown', options: [
    { name: 'Free-for-all', value: 0 }, { name: 'Capture the Flag', value: 4 },
  ] }]);
});

test('SteamCMD app ID is loaded, edited, cleared and switched without deleting the ZIP', async () => {
  const form = editor();
  form.state.applyServer({ ...form.store.current, steamAppId: '123', archive: '/saved.zip' });
  expect(form.state.installSource.value).toBe('steamcmd');
  expect(form.state.form.value.steamAppId).toBe('123');
  expect(form.state.currentArchive.value).toBe('/saved.zip');
  form.state.form.value.steamAppId = '1234567890';
  await form.state.save();
  expect(form.updates.at(-1)?.payload.steamAppId).toBe('1234567890');
  form.state.installSource.value = 'zip';
  await form.state.save();
  expect(form.updates.at(-1)?.payload.steamAppId).toBeNull();
  expect(form.state.currentArchive.value).toBe('/saved.zip');
  expect(form.archiveRemovals).toEqual([]);
  expect(form.archiveUploads).toEqual([]);
  form.state.installSource.value = 'steamcmd';
  expect(form.state.form.value.steamAppId).toBe('1234567890');
});

test('SteamCMD rejects invalid app IDs before saving and accepts valid IDs', async () => {
  const form = editor();
  form.state.installSource.value = 'steamcmd';
  for (const appId of ['', '0', '01', '12345678901', '-1', '+1', ' 1', '1\n', '1.0', 'a']) {
    form.state.form.value.steamAppId = appId;
    await form.state.save();
    expect(form.state.steamAppIdError.value).toBeTruthy();
  }
  expect(form.updates).toEqual([]);
  form.state.form.value.steamAppId = '1';
  await form.state.save();
  expect(form.state.steamAppIdError.value).toBe('');
  expect(form.updates[0]?.payload.steamAppId).toBe('1');
});

test('create preserves a pending ZIP when SteamCMD is selected and resets source on route change', async () => {
  const form = editor();
  form.route.name = 'server-new';
  form.route.params = {};
  await nextTick();
  expect(form.state.installSource.value).toBe('zip');
  form.state.form.value.gameId = 'game';
  form.state.installSource.value = 'steamcmd';
  form.state.form.value.steamAppId = '232330';
  const file = new File(['zip'], 'server.zip');
  form.state.pendingArchive.value = file;
  await form.state.save();
  expect(form.creates[0]?.steamAppId).toBe('232330');
  expect(form.archiveUploads).toEqual([{ id: 8, file }]);
  expect(form.archiveRemovals).toEqual([]);
  form.route.name = 'server-edit';
  form.route.params = { id: '9' };
  await nextTick();
  expect(form.state.installSource.value).toBe('zip');
  expect(form.state.form.value.steamAppId).toBe('');
  expect(form.state.pendingArchive.value).toBeNull();
});

test('immediate file upload and delete refresh script context without resetting unsaved form or fields', async () => {
  const form = editor(null, [{ key: 'port', type: 'number' }]);
  form.state.form.value.name = 'Unsaved name';
  form.state.scripts.value.play = 'unsaved();';
  form.state.blockly.value.play = { retained: true };
  form.state.configRows.value[0].key = 'unsaved-port';
  const rows = form.state.configRows.value;
  const scripts = form.state.scripts.value;
  const blockly = form.state.blockly.value;
  const file = new File(['port=1234'], 'config.cfg');
  form.state.selectConfigFile({ target: { files: [file] } });
  form.state.configFileName.value = ' uploaded.cfg ';
  form.state.configFileDescription.value = ' description ';
  await form.state.uploadConfigFile();
  expect(form.uploads).toEqual([{ id: 7, file, name: 'uploaded.cfg', description: 'description' }]);
  expect(form.state.serverConfigs.value).toEqual([{ name: 'server.cfg', url: '/server.cfg' }, { name: 'uploaded.cfg', url: '/uploaded.cfg' }]);
  expect(form.state.configFile.value).toBeNull();
  expect(form.state.configFileName.value).toBe('');
  expect(form.state.configFileDescription.value).toBe('');
  await form.state.deleteConfigFile(11);
  expect(form.deletions).toEqual([{ id: 7, configId: 11 }]);
  expect(form.state.serverConfigs.value).toEqual([{ name: 'uploaded.cfg', url: '/uploaded.cfg' }]);
  expect(form.state.form.value.name).toBe('Unsaved name');
  expect(form.state.scripts.value).toBe(scripts);
  expect(form.state.scripts.value.play).toBe('unsaved();');
  expect(form.state.blockly.value).toBe(blockly);
  expect(form.state.configRows.value).toBe(rows);
  expect(form.state.configDirty.value).toBe(true);
  expect(form.state.serverConfigFields.value).toEqual([{ key: 'unsaved-port', type: 'number' }]);
  expect(form.updates).toEqual([]);
});

test('create mode, absent file, cancellation and files from another server never dispatch operations', async () => {
  const form = editor();
  await form.state.uploadConfigFile();
  await form.state.deleteConfigFile(999);
  form.controls.confirm = false;
  await form.state.deleteConfigFile(11);
  form.route.name = 'server-new';
  form.route.params = {};
  await nextTick();
  form.state.configFile.value = new File(['data'], 'config.cfg');
  await form.state.uploadConfigFile();
  await form.state.deleteConfigFile(11);
  expect(form.uploads).toEqual([]);
  expect(form.deletions).toEqual([]);
  expect(form.state.serverConfigs.value).toEqual([]);
});

test('file upload failure retains retry inputs and prevents duplicate submissions while pending', async () => {
  const form = editor();
  let reject!: (error: unknown) => void;
  form.controls.upload = () => new Promise<void>((_, fail) => { reject = fail; });
  const file = new File(['data'], 'config.cfg');
  form.state.configFile.value = file;
  form.state.configFileName.value = 'Retry name';
  const uploading = form.state.uploadConfigFile();
  expect(form.state.configFileBusy.value).toBe(true);
  await form.state.uploadConfigFile();
  await form.state.deleteConfigFile(11);
  expect(form.uploads).toHaveLength(1);
  expect(form.deletions).toEqual([]);
  reject({ response: { data: { message: 'Upload rejected' } } });
  await uploading;
  expect(form.state.configFileError.value).toBe('Upload rejected');
  expect(form.state.configFileBusy.value).toBe(false);
  expect(form.state.configFile.value).toBe(file);
  expect(form.state.configFileName.value).toBe('Retry name');
  form.controls.upload = async () => {};
  await form.state.uploadConfigFile();
  expect(form.uploads).toHaveLength(2);
  expect(form.state.configFileError.value).toBe('');
});

test('upload completion after changing routes cannot clear the next server upload draft', async () => {
  const form = editor();
  let finish!: () => void;
  form.controls.upload = () => new Promise<void>((resolve) => { finish = resolve; });
  form.state.configFile.value = new File(['old'], 'old.cfg');
  const uploading = form.state.uploadConfigFile();
  form.route.params = { id: '8' };
  await nextTick();
  const nextFile = new File(['new'], 'new.cfg');
  form.state.configFile.value = nextFile;
  form.state.configFileName.value = 'New server draft';
  finish();
  await uploading;
  expect(form.state.configFile.value).toBe(nextFile);
  expect(form.state.configFileName.value).toBe('New server draft');
  expect(form.state.serverConfigs.value).toEqual([]);
});

test('failed delete leaves file context intact and reports a retryable error', async () => {
  const form = editor();
  form.controls.delete = async () => { throw new Error('offline'); };
  await form.state.deleteConfigFile(11);
  expect(form.state.configFileError.value).toBe('Failed to delete config file.');
  expect(form.state.configFileBusy.value).toBe(false);
  expect(form.state.serverConfigs.value).toEqual([{ name: 'server.cfg', url: '/server.cfg' }]);
});

test('Edit infers legacy field definitions but never sends runtime values on save', async () => {
  const config = { text: '', count: 0, enabled: false, advanced: null, array: [1] };
  const form = editor(config);
  await form.state.save();
  expect(form.updates).toEqual([]);
  expect(form.state.configRows.value.map(({ key, type }) => ({ key, type }))).toEqual([{ key: 'text', type: 'text' }, { key: 'count', type: 'number' }, { key: 'enabled', type: 'boolean' }, { key: 'advanced', type: 'json' }, { key: 'array', type: 'json' }]);
  expect(config).toEqual({ text: '', count: 0, enabled: false, advanced: null, array: [1] });
});

test('explicit empty definitions do not resurrect fields from runtime values', async () => {
  const form = editor({ retained: 42 }, []);
  expect(form.state.configRows.value).toEqual([]);
  await form.state.save();
  expect(form.updates).toEqual([]);
  expect(form.state.configRows.value).toEqual([]);
});

test('renaming, retyping and removing definitions changes definitions only', async () => {
  const form = editor({ port: 'old mismatch', retained: true }, [{ key: 'port', type: 'number' }, { key: 'retained', type: 'boolean' }]);
  const [first, second] = form.state.configRows.value;
  first.key = '__proto__';
  form.state.changeConfigType(first, 'json');
  form.state.removeConfigRow(second.id);
  await form.state.save();
  expect(form.updates[0]?.payload.serverConfigFields).toEqual([{ key: '__proto__', type: 'json' }]);
  expect(form.updates[0]?.payload).not.toHaveProperty('serverConfig');
  form.state.removeConfigRow(first.id);
  await form.state.save();
  expect(form.updates[1]?.payload.serverConfigFields).toEqual([]);
  expect(form.updates[1]?.payload).not.toHaveProperty('serverConfig');
});

test('blank and duplicate names block saving until corrected without trimming exact names', async () => {
  const form = editor();
  for (const key of ['port', 'port', ' \t ']) { form.state.addConfigRow(); form.state.configRows.value.at(-1).key = key; }
  await form.state.save();
  expect(form.updates).toHaveLength(0);
  const [, duplicate, blank] = form.state.configRows.value;
  expect(form.state.configErrors.value[duplicate.id].key).toBeTruthy();
  expect(form.state.configErrors.value[blank.id].key).toBeTruthy();
  duplicate.key = ' port ';
  blank.key = 'PORT';
  await form.state.save();
  expect(form.updates[0]?.payload.serverConfigFields).toEqual([{ key: 'port', type: 'text' }, { key: ' port ', type: 'text' }, { key: 'PORT', type: 'text' }]);
});

test('reusing Edit as New resets definitions, scripts, values and upload retry state', async () => {
  const form = editor({ port: 42 }, [{ key: 'port', type: 'number' }]);
  form.state.form.value.name = 'Unsaved old server';
  form.state.scripts.value.play = 'oldPlay();';
  form.state.blockly.value.play = { blocks: ['old workspace'] };
  form.state.currentArchive.value = '/uploads/servers/archives/old.zip';
  form.state.pendingArchive.value = new File(['old'], 'old.zip');
  form.state.createdServerId.value = 123;
  form.state.configRows.value[0].key = 'unsaved';
  form.state.configConflict.value = true;
  form.state.formError.value = 'Previous save failed';
  form.route.name = 'server-new';
  form.route.params = {};
  await nextTick();
  expect(form.state.isEdit.value).toBe(false);
  expect(form.state.form.value.name).toBe('');
  expect(form.state.form.value.gameId).toBe('');
  expect(form.state.configRows.value).toEqual([]);
  expect(form.state.configDirty.value).toBe(false);
  expect(form.state.configConflict.value).toBe(false);
  expect(form.state.scripts.value.play).toBe('');
  expect(form.state.blockly.value.play).toEqual({});
  expect(form.state.currentArchive.value).toBeNull();
  expect(form.state.pendingArchive.value).toBeNull();
  expect(form.state.createdServerId.value).toBeNull();
  expect(form.state.formError.value).toBe('');
  expect(form.updates).toHaveLength(0);
});

test('external definitions arriving during script flush block the stale save even when clean fields auto-refresh', async () => {
  const form = editor({ port: 42 }, [{ key: 'port', type: 'number' }]);
  let finishFlush!: () => void;
  form.state.runScriptsRef.value = { flush: () => new Promise<void>((resolve) => { finishFlush = resolve; }) };
  const saving = form.state.save();
  expect(form.updates).toHaveLength(0);
  form.store.current.serverConfigFields = [{ key: 'external', type: 'text' }];
  await nextTick();
  expect(form.state.configConflict.value).toBe(false);
  expect(form.state.configRows.value.map(({ key }: { key: string }) => key)).toEqual(['external']);
  finishFlush();
  await saving;
  expect(form.updates).toHaveLength(0);
  expect(form.state.configConflict.value).toBe(true);
  expect(form.state.formError.value).toContain('Reset configuration fields to latest');
});

test('server form keeps file management but no longer embeds a contents editor', () => {
  const template = descriptor.template!.content;
  expect(template).toContain('@click="uploadConfigFile"');
  expect(template).toContain('deleteConfigFile(file.id)');
  expect(template).not.toContain('Edit contents');
  expect(template).not.toContain('fileDraft');
  expect(template).not.toContain('saveFileContents');
  expect(source).not.toContain('getServerConfigContent');
  expect(source).toContain('onBeforeRouteLeave');
  expect(source).toContain('onBeforeRouteUpdate');
});
