<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
import { useRouter, useRoute, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { useServersStore } from '../stores/servers';
import { useAuthStore } from '../stores/auth';
import { listGames } from '../api/games';
import { listAgents } from '../api/agents';
import type { Game } from '../api/games';
import type { Agent } from '../api/agents';
import type { ServerDetail, CreateServerPayload } from '../api/servers';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import RunScripts from '../components/RunScripts.vue';
import LibraryFileAttachments from '../components/LibraryFileAttachments.vue';
import type { LibraryFileAttachment } from '../api/library-files';
import { booleanOptions, configFingerprint, configTypeOptions, dropdownValueTypes, parseDropdownOptions, resolveConfigFields, validateConfigFields } from '../utils/server-config';
import type { DropdownOptionDraft } from '../utils/server-config';
import type { ServerConfigField, ServerConfigValueType } from '../api/servers';
import { formatBytes } from '../utils/format';
import ServerScriptReview from '../components/ServerScriptReview.vue';
import type { ScriptReviewItem } from '../api/servers';
import { buildServerUpdatePayload, hasServerUpdateChanges, scriptOperations } from '../utils/server-update-diff';
import type { ServerFormSnapshot, ScriptOperationKey } from '../utils/server-update-diff';

const router = useRouter();
const route = useRoute();
const store = useServersStore();
const auth = useAuthStore();

const isEdit = computed(() => route.name === 'server-edit');
const formError = ref('');
const loading = ref(false);
const saving = ref(false);
let navigatingAfterSave = false;

type EditTab = 'general' | 'installation' | 'connection' | 'configuration' | 'files' | 'scripts';
const activeTab = ref<EditTab>('general');
const editTabs = computed<{ key: EditTab; label: string }[]>(() => [
  { key: 'general', label: 'General' },
  { key: 'installation', label: 'Installation' },
  { key: 'connection', label: 'Connection' },
  { key: 'configuration', label: 'Configuration' },
  ...(isEdit.value ? [{ key: 'files' as const, label: 'Files' }] : []),
  { key: 'scripts', label: 'Scripts' },
]);

// The detail page links to /servers/:id/edit#config-files-title.
function applyHashTab(hash = route.hash) {
  if (hash !== '#config-files-title') return;
  activeTab.value = 'configuration';
  nextTick(() => document.getElementById('config-files-title')?.scrollIntoView({ block: 'start' }));
}

const games = ref<Game[]>([]);
const agents = ref<Agent[]>([]);

// Run scripts editor — flushed before submit so pending block edits are saved.
const runScriptsRef = ref<InstanceType<typeof RunScripts> | null>(null);
const scriptReviewBusy = ref(false);
const scriptReviewUncertain = ref(false);

function beforeScriptRepair(item: ScriptReviewItem): boolean {
  runScriptsRef.value?.flush();
  return scripts.value[item.operation] === (item.script ?? '')
    && JSON.stringify(blockly.value[item.operation] ?? {}) === JSON.stringify(item.workspace ?? {});
}

function applyScriptRepair(item: ScriptReviewItem) {
  scripts.value = { ...scripts.value, [item.operation]: item.script ?? '' };
  blockly.value = { ...blockly.value, [item.operation]: item.workspace ?? {} };
  runScriptsRef.value?.replaceOperation(item.operation, item.script ?? '', item.workspace ?? {});
}

const emptyForm = () => ({
  name: '',
  description: '',
  gameId: '',
  agentId: '' as string,
  steamAppId: '',
  executable: '',
  gamedigType: '',
  queryPort: '',
  serverPort: '',
  maxPlayers: '',
  autoStart: false,
});
const form = ref(emptyForm());
let savedDescription = '';
const routeGeneration = ref(0);
let ownedDetailReadToken: number | null = null;

function releaseDetailRead() {
  if (ownedDetailReadToken !== null) store.invalidateDetailReads(ownedDetailReadToken);
  ownedDetailReadToken = null;
}

interface ConfigRow {
  id: number;
  key: string;
  type: ServerConfigValueType;
  options: (DropdownOptionDraft & { id: number })[];
}
interface ConfigRowErrors {
  key?: string;
  options?: string;
}

let nextConfigRowId = 0;
const configRows = ref<ConfigRow[]>([]);
const configValidationAttempted = ref(false);
const configBaseline = ref('');
const configSourceBaseline = ref('');
const configConflict = ref(false);
const configDraft = computed(() => configFingerprint(configRows.value.map(({ key, type, options }) => ({
  key, type, ...(type === 'dropdown' ? { options: options.map(({ name, type, raw }) => ({ name, type, raw })) } : {}),
}))));
const configDirty = computed(() => configDraft.value !== configBaseline.value);

function resetConfigDefinitions(server: ServerDetail) {
  configRows.value = resolveConfigFields(server.serverConfigFields, server.serverConfig)
    .map((field) => ({
      key: field.key,
      type: field.type,
      id: nextConfigRowId++,
      options: field.type === 'dropdown' ? field.options.map(({ name, value }) => ({
        id: nextConfigRowId++,
        name,
        type: typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'text',
        raw: String(value),
      })) : [],
    }));
  configBaseline.value = configDraft.value;
  configSourceBaseline.value = configFingerprint([server.serverConfigFields ?? null, server.serverConfig]);
  configConflict.value = false;
  configValidationAttempted.value = false;
}

watch(() => store.current && configFingerprint([store.current.serverConfigFields ?? null, store.current.serverConfig]), (source) => {
  if (!isEdit.value || !store.current || store.current.id !== parseServerId() || !configSourceBaseline.value || source === configSourceBaseline.value) return;
  if (configDirty.value) configConflict.value = true;
  else resetConfigDefinitions(store.current);
});

function addConfigRow() {
  configRows.value.push({ id: nextConfigRowId++, key: '', type: 'text', options: [] });
}

function removeConfigRow(id: number) {
  configRows.value = configRows.value.filter((row) => row.id !== id);
}

function changeConfigType(row: ConfigRow, type: string | number) {
  if (!configTypeOptions.some((option) => option.value === type)) return;
  row.type = type as ServerConfigField['type'];
  if (row.type === 'dropdown' && !row.options.length) addDropdownOption(row);
}

function addDropdownOption(row: ConfigRow) {
  row.options.push({ id: nextConfigRowId++, name: '', type: 'text', raw: '' });
}

const dropdowns = computed(() => configRows.value.map((row) => row.type === 'dropdown' ? parseDropdownOptions(row.options) : null));
const configValidation = computed(() => validateConfigFields(configRows.value));
const configErrors = computed<Record<number, ConfigRowErrors>>(() => Object.fromEntries(
  configValidationAttempted.value ? configRows.value.map((row, index) => [row.id, {
    key: configValidation.value[index],
    options: dropdowns.value[index]?.error,
  }]) : [],
));

const emptyScripts = (): Record<string, string> => ({
  install: '',
  uninstall: '',
  play: '',
  stop: '',
  query: '',
});
const scripts = ref(emptyScripts());

type BlocklyState = Record<string, unknown>;
const emptyBlockly = (): Record<string, BlocklyState> => ({
  install: {},
  uninstall: {},
  play: {},
  stop: {},
  query: {},
});
const blockly = ref(emptyBlockly());
const configFiles = computed(() => isEdit.value && store.current?.id === parseServerId()
  ? store.configs.filter((config) => config.serverId === parseServerId()) : []);
const serverConfigs = computed(() => configFiles.value.map(({ name, url }) => ({ name, url })));
const attachedLibraryFiles = ref<LibraryFileAttachment[]>([]);
const serverConfigFields = computed(() => configRows.value.map(({ key, type }) => ({ key, type })));
const configFileName = ref('');
const configFileDescription = ref('');
const configFile = ref<File | null>(null);
const configFileInput = ref<HTMLInputElement | null>(null);
const configFileBusy = ref(false);
const configFileError = ref('');
const fileActionsBusy = computed(() => configFileBusy.value || saving.value);

// Archive state. In create mode the file is held until the server exists.
const currentArchive = ref<string | null>(null);
const pendingArchive = ref<File | null>(null);
const archiveUploading = ref(false);
const installSource = ref<'zip' | 'steamcmd'>('zip');
const steamAppIdError = ref('');

// Guards against creating a duplicate server when a post-create archive upload fails.
const createdServerId = ref<number | null>(null);

const gameOptions = computed(() => [
  { value: '', label: 'Select a game' },
  ...games.value.map((game) => ({ value: game.id, label: game.name })),
]);

const selectedGame = computed(() => games.value.find((game) => game.id === form.value.gameId));

// Tracks the previously selected game so changing the game updates fields that
// were inherited from it, while leaving manual overrides alone.
const previousGame = ref<Game | null>(null);
const suppressGamePrefill = ref(false);

// Diff-based saving: only fields that changed since the loaded baseline are
// sent, so a concurrent editor's changes to untouched fields survive.
function draftConfigFields(): ServerConfigField[] {
  return configRows.value.map(({ key, type }, index) => type === 'dropdown'
    ? { key, type, options: dropdowns.value[index]?.options ?? [] }
    : { key, type });
}

function currentSnapshot(fields: ServerConfigField[] = draftConfigFields()): ServerFormSnapshot {
  return {
    name: form.value.name.trim(),
    description: form.value.description.trim(),
    gameId: form.value.gameId,
    agentId: form.value.agentId ? Number(form.value.agentId) : null,
    steamAppId: installSource.value === 'steamcmd' ? form.value.steamAppId : null,
    executable: form.value.executable.trim(),
    gamedigType: form.value.gamedigType.trim() || null,
    queryPort: form.value.queryPort ? Number(form.value.queryPort) : null,
    serverPort: form.value.serverPort ? Number(form.value.serverPort) : null,
    maxPlayers: form.value.maxPlayers ? Number(form.value.maxPlayers) : null,
    autoStart: form.value.autoStart,
    configFields: fields,
    configFieldsFingerprint: configDraft.value,
    scripts: { ...scripts.value } as Record<ScriptOperationKey, string>,
    blockly: { ...blockly.value } as Record<ScriptOperationKey, BlocklyState>,
  };
}

function emptyBaseline(): ServerFormSnapshot {
  return {
    name: '',
    description: '',
    gameId: '',
    agentId: null,
    steamAppId: null,
    executable: '',
    gamedigType: null,
    queryPort: null,
    serverPort: null,
    maxPlayers: null,
    autoStart: false,
    configFields: [],
    configFieldsFingerprint: configFingerprint([]),
    scripts: { install: '', uninstall: '', play: '', stop: '', query: '' },
    blockly: { install: {}, uninstall: {}, play: {}, stop: {}, query: {} },
  };
}
const baselineSnapshot = ref<ServerFormSnapshot>(emptyBaseline());

// configBaseline tracks the live definitions baseline (it resets when a remote
// change arrives while the draft is clean), so use it for the config diff.
const updatePayload = computed(() => buildServerUpdatePayload(
  { ...baselineSnapshot.value, configFieldsFingerprint: configBaseline.value },
  currentSnapshot(),
));
const formDirty = computed(() => hasServerUpdateChanges(updatePayload.value)
  || (!isEdit.value && pendingArchive.value !== null));
const tabDirty = computed<Record<EditTab, boolean>>(() => {
  const keys = new Set(Object.keys(updatePayload.value));
  return {
    general: ['name', 'description', 'gameId', 'agentId'].some((key) => keys.has(key)),
    installation: keys.has('steamAppId') || (!isEdit.value && pendingArchive.value !== null),
    connection: ['executable', 'gamedigType', 'queryPort', 'serverPort', 'maxPlayers', 'autoStart'].some((key) => keys.has(key)),
    configuration: keys.has('serverConfigFields'),
    files: false,
    scripts: scriptOperations.some((operation) => keys.has(operation)),
  };
});

function resetLocalState() {
  navigatingAfterSave = false;
  scriptReviewUncertain.value = false;
  scriptReviewBusy.value = false;
  attachedLibraryFiles.value = [];
  suppressGamePrefill.value = true;
  form.value = emptyForm();
  savedDescription = '';
  scripts.value = emptyScripts();
  blockly.value = emptyBlockly();
  baselineSnapshot.value = emptyBaseline();
  activeTab.value = 'general';
  configFileName.value = '';
  configFileDescription.value = '';
  configFile.value = null;
  configFileBusy.value = false;
  configFileError.value = '';
  configRows.value = [];
  nextConfigRowId = 0;
  configBaseline.value = configDraft.value;
  configSourceBaseline.value = '';
  configConflict.value = false;
  configValidationAttempted.value = false;
  currentArchive.value = null;
  pendingArchive.value = null;
  archiveUploading.value = false;
  installSource.value = 'zip';
  steamAppIdError.value = '';
  createdServerId.value = null;
  previousGame.value = null;
  formError.value = '';
  saving.value = false;
  loading.value = false;
  const generation = routeGeneration.value;
  nextTick(() => {
    if (generation === routeGeneration.value) suppressGamePrefill.value = false;
  });
}

function onGameChange(): void {
  const game = selectedGame.value;
  if (!game) return;

  const prev = previousGame.value;
  const previousAuto = prev ? `${prev.name} Server` : '';
  const previousGamedig = prev?.gamedigType ?? '';
  const previousQuery = prev?.queryPort != null ? String(prev.queryPort) : '';

  if (!form.value.name.trim() || form.value.name === previousAuto) {
    form.value.name = `${game.name} Server`;
  }
  if (!form.value.gamedigType.trim() || form.value.gamedigType === previousGamedig) {
    form.value.gamedigType = game.gamedigType ?? '';
  }
  if (!form.value.queryPort.trim() || form.value.queryPort === previousQuery) {
    form.value.queryPort = game.queryPort != null ? String(game.queryPort) : '';
  }
  previousGame.value = game;
}

watch(
  () => form.value.gameId,
  () => {
    if (suppressGamePrefill.value) return;
    onGameChange();
  },
);

const agentOptions = computed(() => [
  { value: '', label: 'Unassigned' },
  ...agents.value.map((agent) => ({ value: String(agent.id), label: agent.name })),
]);

function applyServer(server: ServerDetail) {
  // Applying a server must not trigger the game-change prefill.
  suppressGamePrefill.value = true;
  savedDescription = server.description ?? '';

  form.value = {
    name: server.name,
    description: savedDescription,
    gameId: server.gameId,
    agentId: server.agentId != null ? String(server.agentId) : '',
    steamAppId: server.steamAppId ?? '',
    executable: server.executable ?? '',
    gamedigType: server.gamedigType ?? '',
    queryPort: server.queryPort != null ? String(server.queryPort) : '',
    serverPort: server.serverPort != null ? String(server.serverPort) : '',
    maxPlayers: server.maxPlayers != null ? String(server.maxPlayers) : '',
    autoStart: server.autoStart,
  };
  resetConfigDefinitions(server);
  scripts.value = {
    install: server.install ?? '',
    uninstall: server.uninstall ?? '',
    play: server.play ?? '',
    stop: server.stop ?? '',
    query: server.query ?? '',
  };
  blockly.value = {
    install: (server.installBlockly ?? {}) as BlocklyState,
    uninstall: (server.uninstallBlockly ?? {}) as BlocklyState,
    play: (server.playBlockly ?? {}) as BlocklyState,
    stop: (server.stopBlockly ?? {}) as BlocklyState,
    query: (server.queryBlockly ?? {}) as BlocklyState,
  };
  currentArchive.value = server.archive;
  installSource.value = server.steamAppId != null ? 'steamcmd' : 'zip';
  steamAppIdError.value = '';
  previousGame.value = games.value.find((game) => game.id === server.gameId) ?? null;
  // The refs now mirror the loaded server; snapshot them as the diff baseline.
  baselineSnapshot.value = currentSnapshot();
  const generation = routeGeneration.value;
  nextTick(() => {
    if (generation === routeGeneration.value) suppressGamePrefill.value = false;
  });
}

function parseServerId(): number | null {
  const id = Number(route.params.id);
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function loadOptions() {
  const [gameResult, agentResult] = await Promise.allSettled([
    listGames({ perPage: 100 }),
    listAgents({ perPage: 100 }),
  ]);
  if (gameResult.status === 'fulfilled') games.value = gameResult.value.items;
  if (agentResult.status === 'fulfilled') agents.value = agentResult.value.items;
}

async function loadServerForEdit(generation = routeGeneration.value) {
  if (!isEdit.value || generation !== routeGeneration.value) return;
  const id = parseServerId();
  if (id === null) {
    formError.value = 'Invalid server id.';
    return;
  }
  const request = store.fetchServer(id);
  ownedDetailReadToken = store.getDetailReadToken();
  const server = await request;
  if (generation !== routeGeneration.value || !isEdit.value || parseServerId() !== id) return;
  if (server) {
    applyServer(server);
  } else {
    formError.value = 'Server not found.';
  }
}

async function onArchiveChange(event: Event) {
  const generation = routeGeneration.value;
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  if (isEdit.value) {
    const id = parseServerId();
    if (id === null) {
      input.value = '';
      return;
    }
    archiveUploading.value = true;
    formError.value = '';
    try {
      const updated = await store.uploadArchive(id, file);
      if (generation !== routeGeneration.value) return;
      currentArchive.value = updated.archive;
    } catch (e: any) {
      if (generation !== routeGeneration.value) return;
      formError.value = e?.response?.data?.message || 'Failed to upload archive.';
      input.value = '';
    } finally {
      if (generation === routeGeneration.value) archiveUploading.value = false;
    }
    return;
  }

  pendingArchive.value = file;
}

function clearPendingArchive() {
  pendingArchive.value = null;
}

function selectConfigFile(event: Event) {
  configFile.value = (event.target as HTMLInputElement).files?.[0] ?? null;
}

function configFileMessage(error: unknown, fallback: string): string {
  const response = error as { response?: { data?: { message?: string } } };
  return response?.response?.data?.message || fallback;
}

async function uploadConfigFile() {
  const id = parseServerId();
  const file = configFile.value;
  if (!isEdit.value || id === null || store.current?.id !== id || !file || fileActionsBusy.value) return;
  const generation = routeGeneration.value;
  configFileBusy.value = true;
  configFileError.value = '';
  try {
    await store.uploadConfig(id, file, configFileName.value.trim() || undefined, configFileDescription.value.trim() || undefined);
    if (generation !== routeGeneration.value || parseServerId() !== id) return;
    configFile.value = null;
    configFileName.value = '';
    configFileDescription.value = '';
    if (configFileInput.value) configFileInput.value.value = '';
  } catch (error: unknown) {
    if (generation === routeGeneration.value && parseServerId() === id) {
      configFileError.value = configFileMessage(error, 'Failed to upload config file.');
    }
  } finally {
    if (generation === routeGeneration.value && parseServerId() === id) configFileBusy.value = false;
  }
}

async function deleteConfigFile(configId: number) {
  const id = parseServerId();
  if (!isEdit.value || id === null || fileActionsBusy.value || !configFiles.value.some((file) => file.id === configId)) return;
  if (!confirm('Delete this config file? This takes effect immediately, even if you cancel the form.')) return;
  const generation = routeGeneration.value;
  configFileBusy.value = true;
  configFileError.value = '';
  try {
    await store.deleteConfig(id, configId);
  } catch (error: unknown) {
    if (generation === routeGeneration.value && parseServerId() === id) {
      configFileError.value = configFileMessage(error, 'Failed to delete config file.');
    }
  } finally {
    if (generation === routeGeneration.value && parseServerId() === id) configFileBusy.value = false;
  }
}

async function removeArchive() {
  const generation = routeGeneration.value;
  const id = parseServerId();
  if (id === null) return;
  formError.value = '';
  try {
    const updated = await store.removeArchive(id);
    if (generation !== routeGeneration.value) return;
    currentArchive.value = updated.archive;
  } catch (e: any) {
    if (generation !== routeGeneration.value) return;
    formError.value = e?.response?.data?.message || 'Failed to remove archive.';
  }
}

/** Field definitions never replace or delete saved runtime values. */
function buildServerConfigFields(): { fields?: ServerConfigField[]; error?: string } {
  configValidationAttempted.value = true;
  if (Object.keys(configValidation.value).length || dropdowns.value.some((result) => result?.error)) {
    return { error: 'Check the highlighted server config fields.' };
  }
  return { fields: configRows.value.map(({ key, type }, index) => type === 'dropdown'
    ? { key, type, options: dropdowns.value[index]!.options }
    : { key, type }) };
}

async function save() {
  if (fileActionsBusy.value || scriptReviewBusy.value || scriptReviewUncertain.value) return;
  const generation = routeGeneration.value;
  formError.value = '';
  if (configConflict.value) {
    formError.value = 'Reset configuration fields to latest before saving.';
    return;
  }

  // A blank name is derived from the game on the server.
  const name = form.value.name.trim();
  if (!form.value.gameId) {
    formError.value = 'Game is required.';
    return;
  }

  steamAppIdError.value = installSource.value === 'steamcmd' && !/^[1-9][0-9]{0,9}$/.test(form.value.steamAppId)
    ? 'Enter a positive App ID of up to 10 digits, without leading zeroes.' : '';
  if (steamAppIdError.value) return;

  const { fields, error } = buildServerConfigFields();
  if (error) {
    formError.value = error;
    return;
  }

  // Flush any block edits that have not emitted a change event yet.
  const configSourceAtSubmit = configSourceBaseline.value;
  await runScriptsRef.value?.flush();
  if (generation !== routeGeneration.value) return;
  if (isEdit.value && (configConflict.value || (store.current?.id === parseServerId()
    && configFingerprint([store.current.serverConfigFields ?? null, store.current.serverConfig]) !== configSourceAtSubmit))) {
    configConflict.value = true;
    formError.value = 'Saved configuration or definitions changed. Reset configuration fields to latest before saving.';
    return;
  }

  const description = form.value.description.trim();
  saving.value = true;
  try {
    if (isEdit.value) {
      const id = parseServerId();
      if (id === null) {
        formError.value = 'Invalid server id.';
        return;
      }
      // Partial PATCH: only fields changed since load are sent, so a
      // concurrent editor's changes to untouched fields are preserved.
      const payload = buildServerUpdatePayload(
        { ...baselineSnapshot.value, configFieldsFingerprint: configBaseline.value },
        currentSnapshot(fields),
      );
      if (hasServerUpdateChanges(payload)) {
        await store.updateServer(id, payload);
      }
      if (generation !== routeGeneration.value) return;
      baselineSnapshot.value = currentSnapshot(fields);
      // Advance the config baselines so the saved draft is the new clean state.
      configBaseline.value = configDraft.value;
      if (store.current?.id === id) {
        configSourceBaseline.value = configFingerprint([store.current.serverConfigFields ?? null, store.current.serverConfig]);
      }
      navigatingAfterSave = true;
      router.push(`/servers/${id}`);
      return;
    }

    const payload: CreateServerPayload = {
      name,
      description: description === savedDescription ? undefined : description || null,
      gameId: form.value.gameId,
      agentId: form.value.agentId ? Number(form.value.agentId) : null,
      steamAppId: installSource.value === 'steamcmd' ? form.value.steamAppId : null,
      executable: form.value.executable.trim() || undefined,
      gamedigType: form.value.gamedigType.trim() || null,
      queryPort: form.value.queryPort ? Number(form.value.queryPort) : undefined,
      serverPort: form.value.serverPort ? Number(form.value.serverPort) : undefined,
      maxPlayers: form.value.maxPlayers ? Number(form.value.maxPlayers) : undefined,
      autoStart: form.value.autoStart,
      serverConfigFields: fields,
      // Send null (not undefined) when a script is cleared, so the partial
      // update persists NULL instead of leaving the stored script unchanged.
      install: scripts.value.install || null,
      uninstall: scripts.value.uninstall || null,
      play: scripts.value.play || null,
      stop: scripts.value.stop || null,
      query: scripts.value.query || null,
      // Empty objects explicitly clear saved workspaces on partial updates.
      installBlockly: blockly.value.install,
      uninstallBlockly: blockly.value.uninstall,
      playBlockly: blockly.value.play,
      stopBlockly: blockly.value.stop,
      queryBlockly: blockly.value.query,
    };

    let serverId = createdServerId.value;
    if (serverId === null) {
      const server = await store.createServer(payload);
      if (generation !== routeGeneration.value) return;
      serverId = server.id;
      createdServerId.value = serverId;
      savedDescription = server.description ?? '';
    } else {
      // A previous submit created the server but failed to upload the archive.
      // Persist any edits before retrying the upload.
      await store.updateServer(serverId, payload);
      if (generation !== routeGeneration.value) return;
      savedDescription = description;
    }

    if (pendingArchive.value) {
      try {
        await store.uploadArchive(serverId, pendingArchive.value);
        if (generation !== routeGeneration.value) return;
      } catch (e: any) {
        if (generation !== routeGeneration.value) return;
        // The server exists; stay on the form so a retry does not create a duplicate.
        formError.value =
          e?.response?.data?.message || 'Server created, but the archive upload failed.';
        return;
      }
    }

    baselineSnapshot.value = currentSnapshot(fields);
    configBaseline.value = configDraft.value;
    pendingArchive.value = null;
    navigatingAfterSave = true;
    router.push(`/servers/${serverId}`);
  } catch (e: any) {
    if (generation !== routeGeneration.value) return;
    formError.value = e?.response?.data?.message || 'Failed to save server. Please try again.';
  } finally {
    if (generation === routeGeneration.value) saving.value = false;
  }
}

function confirmDiscard(): boolean {
  if (navigatingAfterSave) return true;
  return !formDirty.value || confirm('Discard unsaved changes?');
}

function cancelForm() {
  if (saving.value) return;
  if (!confirmDiscard()) return;
  navigatingAfterSave = true;
  router.push(isEdit.value ? `/servers/${route.params.id}` : '/servers');
}

onBeforeRouteLeave(() => {
  if (navigatingAfterSave) return true;
  if (saving.value) return false;
  return confirmDiscard();
});
// Create and edit reuse this component; guard param/name changes too.
onBeforeRouteUpdate((to, from) => {
  if (navigatingAfterSave) return true;
  if (saving.value) return false;
  if (to.name === from.name && to.params.id === from.params.id) {
    applyHashTab(to.hash);
    return true;
  }
  return confirmDiscard();
});
function guardUnload(event: BeforeUnloadEvent) {
  if (!formDirty.value && !saving.value) return;
  event.preventDefault();
  event.returnValue = '';
}

onMounted(async () => {
  if (auth.user?.role !== 'admin') {
    router.replace(auth.user ? '/' : '/login');
    return;
  }

  window.addEventListener('beforeunload', guardUnload);
  const generation = routeGeneration.value;
  loading.value = true;
  try {
    await loadOptions();
    if (generation !== routeGeneration.value) return;
    if (isEdit.value) await loadServerForEdit(generation);
  } finally {
    if (generation === routeGeneration.value) loading.value = false;
  }
  if (generation === routeGeneration.value) applyHashTab();
});

// Create and edit share this component. Invalidate old work before resetting
// the local editor, without remounting the application shell.
watch(
  () => `${String(route.name)}:${String(route.params.id ?? '')}`,
  async () => {
    const generation = ++routeGeneration.value;
    releaseDetailRead();
    resetLocalState();
    if (!isEdit.value) return;
    loading.value = true;
    try {
      await loadServerForEdit(generation);
    } finally {
      if (generation === routeGeneration.value) loading.value = false;
    }
    if (generation === routeGeneration.value) applyHashTab();
  },
  { flush: 'sync' },
);

onUnmounted(() => {
  routeGeneration.value++;
  releaseDetailRead();
  window.removeEventListener('beforeunload', guardUnload);
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>{{ isEdit ? 'Edit Server' : 'New Server' }}</template>

    <form :key="routeGeneration" @submit.prevent="save" class="flex flex-col gap-6">
      <div class="tabs tabs-boxed w-full grid-cols-none flex-nowrap overflow-x-auto">
        <input
          id="server-edit-tab-general"
          v-model="activeTab"
          type="radio"
          name="server-edit-tabs"
          value="general"
          autocomplete="off"
          class="tab min-w-max flex-1 whitespace-nowrap"
          :aria-label="tabDirty.general ? 'General (unsaved changes)' : 'General'"
        />
        <!-- General -->
        <div v-show="activeTab === 'general'" id="server-edit-panel-general" role="tabpanel" aria-labelledby="server-edit-tab-general" class="tab-content bg-base-100 p-6 flex flex-col gap-6">
      <!-- Basic Info -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Basic Info</h2>

          <FormField
            v-model="form.name"
            label="Name"
            id="server-name"
            name="name"
            placeholder="Defaults to the game name + Server"
          />

          <label class="form-control" for="server-description">
            <span class="label-text">Description</span>
            <textarea
              id="server-description"
              v-model="form.description"
              class="textarea textarea-bordered"
              name="description"
              rows="3"
              maxlength="2000"
              placeholder="Add a short description for players"
            ></textarea>
          </label>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField
              v-model="form.gameId"
              label="Game"
              id="server-game"
              name="gameId"
              variant="select"
              :options="gameOptions"
              required
            />
            <FormField
              v-model="form.agentId"
              label="Agent"
              id="server-agent"
              name="agentId"
              variant="select"
              :options="agentOptions"
            />
          </div>
        </div>
      </div>
      </div>

      <input
        id="server-edit-tab-installation"
        v-model="activeTab"
        type="radio"
        name="server-edit-tabs"
        value="installation"
        autocomplete="off"
        class="tab min-w-max flex-1 whitespace-nowrap"
        :aria-label="tabDirty.installation ? 'Installation (unsaved changes)' : 'Installation'"
      />
      <!-- Installation -->
      <div v-show="activeTab === 'installation'" id="server-edit-panel-installation" role="tabpanel" aria-labelledby="server-edit-tab-installation" class="tab-content bg-base-100 p-6 flex flex-col gap-6">
      <!-- Archive -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Archive</h2>
          <fieldset class="flex flex-wrap gap-4">
            <legend class="label-text mb-2">Install source</legend>
            <label class="flex items-center gap-2">
              <input v-model="installSource" type="radio" name="install-source" value="zip" class="radio radio-sm" />
              <span>ZIP archive</span>
            </label>
            <label class="flex items-center gap-2">
              <input v-model="installSource" type="radio" name="install-source" value="steamcmd" class="radio radio-sm" />
              <span>SteamCMD</span>
            </label>
          </fieldset>
          <FormField
            v-if="installSource === 'steamcmd'"
            v-model="form.steamAppId"
            label="SteamCMD App ID"
            id="server-steam-app-id"
            name="steamAppId"
            placeholder="e.g. 232330"
            :error="steamAppIdError"
          />
          <p class="text-sm opacity-70">
            SteamCMD takes precedence over ZIP. Switching sources does not remove an uploaded ZIP.
            A saved Install script can run without an archive. When the script uses Download File and no server ZIP is uploaded, it skips the game's archive.
          </p>
          <p class="text-sm opacity-60">Upload a ZIP archive containing the game server files.</p>

          <div
            v-if="currentArchive"
            class="flex items-center gap-3 p-3 bg-base-200 rounded-lg"
          >
            <span class="text-sm truncate flex-1 font-mono">{{ currentArchive }}</span>
            <a
              :href="currentArchive"
              target="_blank"
              rel="noopener"
              class="btn btn-sm btn-outline"
            >
              Download
            </a>
            <button
              v-if="isEdit"
              type="button"
              class="btn btn-sm btn-error"
              @click="removeArchive"
            >
              Remove
            </button>
          </div>

          <div
            v-else-if="pendingArchive"
            class="flex items-center gap-3 p-3 bg-base-200 rounded-lg"
          >
            <span class="text-sm truncate flex-1">{{ pendingArchive.name }}</span>
            <span class="text-xs opacity-60">Will upload on save</span>
            <button
              type="button"
              class="btn btn-sm btn-ghost"
              @click="clearPendingArchive"
            >
              Clear
            </button>
          </div>

          <input
            id="file-archive"
            type="file"
            accept=".zip"
            :disabled="archiveUploading"
            class="file-input file-input-bordered w-full"
            @change="onArchiveChange"
          />
          <span v-if="archiveUploading" class="text-xs opacity-60 flex items-center gap-1">
            <span class="loading loading-spinner loading-xs"></span>
            Uploading archive...
          </span>
        </div>
      </div>
      </div>

      <input
        id="server-edit-tab-connection"
        v-model="activeTab"
        type="radio"
        name="server-edit-tabs"
        value="connection"
        autocomplete="off"
        class="tab min-w-max flex-1 whitespace-nowrap"
        :aria-label="tabDirty.connection ? 'Connection (unsaved changes)' : 'Connection'"
      />
      <!-- Connection -->
      <div v-show="activeTab === 'connection'" id="server-edit-panel-connection" role="tabpanel" aria-labelledby="server-edit-tab-connection" class="tab-content bg-base-100 p-6 flex flex-col gap-6">
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Connection</h2>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField
              v-model="form.executable"
              label="Executable"
              id="server-executable"
              name="executable"
              placeholder="e.g. srcds_run"
            />
            <FormField
              v-model="form.gamedigType"
              label="GameDig Type"
              id="server-gamedig-type"
              name="gamedigType"
              placeholder="e.g. csgo, valve, minecraft"
            />
            <FormField
              v-model="form.queryPort"
              label="Query Port"
              id="server-query-port"
              name="queryPort"
              type="number"
              placeholder="e.g. 27015"
            />
            <FormField
              v-model="form.serverPort"
              label="Server Port"
              id="server-server-port"
              name="serverPort"
              type="number"
              placeholder="e.g. 27015"
            />
            <FormField
              v-model="form.maxPlayers"
              label="Max Players"
              id="server-max-players"
              name="maxPlayers"
              type="number"
              placeholder="e.g. 24"
            />
          </div>

          <label class="label cursor-pointer justify-start gap-2">
            <input
              id="server-auto-start"
              name="autoStart"
              v-model="form.autoStart"
              type="checkbox"
              class="checkbox"
            />
            <span class="label-text">Auto-start with agent</span>
          </label>
        </div>
      </div>
      </div>

      <input
        id="server-edit-tab-configuration"
        v-model="activeTab"
        type="radio"
        name="server-edit-tabs"
        value="configuration"
        autocomplete="off"
        class="tab min-w-max flex-1 whitespace-nowrap"
        :aria-label="tabDirty.configuration ? 'Configuration (unsaved changes)' : 'Configuration'"
      />
      <!-- Configuration -->
      <div v-show="activeTab === 'configuration'" id="server-edit-panel-configuration" role="tabpanel" aria-labelledby="server-edit-tab-configuration" class="tab-content bg-base-100 p-6 flex flex-col gap-6">
      <!-- Server Config -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Server Configuration Fields</h2>
          <p class="text-sm opacity-70">
            Define field names and types here. Enter and save their runtime values on the server detail page.
          </p>
          <p class="text-sm opacity-70">
            Changing or removing definitions never deletes saved runtime values. Configuration is not secret storage.
          </p>
          <div v-if="configConflict" role="alert" class="alert alert-warning text-sm">
            Saved configuration or definitions changed while you were editing.
            <button v-if="store.current" type="button" class="btn btn-sm" @click="resetConfigDefinitions(store.current)">Reset fields to latest</button>
          </div>
          <p v-if="!configRows.length" class="text-sm py-4">
            No fields defined. Add a field to make its value editable on the detail page.
          </p>
          <div
            v-for="(row, index) in configRows"
            :key="row.id"
            class="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_12rem_auto] gap-3 items-start border-b border-base-300 pb-4"
          >
            <FormField
              v-model="row.key"
              :id="`server-config-${row.id}-key`"
              :name="`serverConfigFields[${row.id}].key`"
              :label="`Field name ${index + 1}`"
              placeholder="e.g. server_name"
              :error="configErrors[row.id]?.key"
              class="min-w-0"
            />
            <FormField
              :model-value="row.type"
              @update:model-value="changeConfigType(row, $event)"
              :id="`server-config-${row.id}-type`"
              :name="`serverConfigFields[${row.id}].type`"
              :label="`Type ${index + 1}`"
              variant="select"
              :options="configTypeOptions"
              class="min-w-0"
            />
            <button
              type="button"
              class="btn btn-sm btn-ghost justify-self-start lg:mt-6"
              :aria-label="`Remove setting ${index + 1}${row.key ? `: ${row.key}` : ''}`"
              @click="removeConfigRow(row.id)"
            >
              Remove
            </button>
            <div v-if="row.type === 'dropdown'" class="flex min-w-0 flex-col gap-3 md:col-span-3">
              <div
                v-for="(option, optionIndex) in row.options"
                :key="option.id"
                class="grid grid-cols-1 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_9rem_minmax(0,1fr)_auto]"
              >
                <FormField v-model="option.name" label="Option name" :id="`server-config-option-${option.id}-name`" class="min-w-0" />
                <FormField
                  :model-value="option.type"
                  label="Value type"
                  :id="`server-config-option-${option.id}-type`"
                  variant="select"
                  :options="dropdownValueTypes"
                  @update:model-value="option.type = $event as DropdownOptionDraft['type']"
                />
                <FormField
                  v-model="option.raw"
                  label="Value"
                  :id="`server-config-option-${option.id}-value`"
                  :variant="option.type === 'boolean' ? 'select' : 'input'"
                  :type="option.type === 'number' ? 'number' : 'text'"
                  :step="option.type === 'number' ? 'any' : undefined"
                  :options="option.type === 'boolean' ? booleanOptions : undefined"
                  class="min-w-0"
                />
                <button
                  type="button"
                  class="btn btn-sm btn-ghost justify-self-start sm:mt-6"
                  :aria-label="`Remove option ${optionIndex + 1}${option.name ? `: ${option.name}` : ''}`"
                  @click="row.options.splice(optionIndex, 1)"
                >Remove</button>
              </div>
              <p v-if="configErrors[row.id]?.options" class="text-sm text-error">{{ configErrors[row.id]?.options }}</p>
              <button
                type="button"
                class="btn btn-sm btn-outline self-start"
                :disabled="row.options.length >= 100"
                @click="addDropdownOption(row)"
              >Add option</button>
            </div>
          </div>
          <button type="button" class="btn btn-sm btn-outline self-start" @click="addConfigRow">
            Add field
          </button>
        </div>
      </div>

      <section class="card bg-base-100 shadow-md" aria-labelledby="config-files-title">
        <div class="card-body">
          <h2 id="config-files-title" class="card-title">Config Files</h2>
          <p v-if="!isEdit" class="text-sm opacity-70">Save the server before uploading config files.</p>
          <template v-else>
            <p class="text-sm opacity-70">
              Upload and delete take effect immediately, independently of Save Changes. Cancel does not undo file changes.
              Edit file contents from the server detail page.
              Use Download Config in scripts to copy a file to the server. Known file URLs are public: do not store secrets here.
            </p>
            <div v-if="configFileError" role="alert" class="alert alert-error text-sm py-2">{{ configFileError }}</div>
            <ul v-if="configFiles.length" class="divide-y divide-base-300">
              <li v-for="file in configFiles" :key="file.id" class="flex flex-col md:flex-row md:items-center gap-3 py-3">
                <div class="min-w-0 flex-1">
                  <p class="font-medium break-words">{{ file.name }}</p>
                  <p class="text-xs opacity-70 break-words">{{ file.filename }} · {{ file.size === null ? 'Size unknown' : formatBytes(file.size) }}</p>
                  <p v-if="file.description" class="text-sm opacity-70 break-words">{{ file.description }}</p>
                </div>
                <div class="flex flex-wrap gap-2 shrink-0">
                  <a :href="file.url" download class="btn btn-sm btn-outline" :aria-label="`Download ${file.name}`">Download</a>
                  <button type="button" class="btn btn-sm btn-error" :disabled="fileActionsBusy" :aria-label="`Delete ${file.name}`" @click="deleteConfigFile(file.id)">Delete</button>
                </div>
              </li>
            </ul>
            <p v-else class="text-sm py-3 opacity-70">No config files uploaded.</p>
            <fieldset class="flex flex-col gap-4 border-t border-base-300 pt-4" :disabled="fileActionsBusy || store.current?.id !== parseServerId()">
              <legend class="font-medium pt-4">Upload a config file</legend>
              <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                <FormField v-model="configFileName" id="config-file-name" name="configFileName" label="Name (optional)" placeholder="Defaults to the filename" />
                <FormField v-model="configFileDescription" id="config-file-description" name="configFileDescription" label="Description (optional)" />
              </div>
              <label class="form-control gap-1" for="server-config-file">
                <span class="label-text">File</span>
                <input id="server-config-file" ref="configFileInput" type="file" class="file-input file-input-bordered w-full" @change="selectConfigFile" />
              </label>
              <button type="button" class="btn btn-sm btn-outline self-start" :disabled="!configFile || fileActionsBusy" @click="uploadConfigFile">
                <span v-if="configFileBusy" class="loading loading-spinner loading-xs" aria-hidden="true"></span>
                Upload file
              </button>
            </fieldset>
          </template>
        </div>
      </section>
      </div>

      <input
        id="server-edit-tab-files"
        v-if="isEdit"
        v-model="activeTab"
        type="radio"
        name="server-edit-tabs"
        value="files"
        autocomplete="off"
        class="tab min-w-max flex-1 whitespace-nowrap"
        aria-label="Files"
      />
      <!-- Files -->
      <div v-if="isEdit" v-show="activeTab === 'files'" id="server-edit-panel-files" role="tabpanel" aria-labelledby="server-edit-tab-files" class="tab-content bg-base-100 p-6 flex flex-col gap-6">
      <LibraryFileAttachments
        v-if="isEdit && !loading && store.current && store.current.id === parseServerId()"
        :key="`files-${routeGeneration}`"
        :target="{ kind: 'server', id: store.current.id }"
        editable
        :disabled="fileActionsBusy || archiveUploading || loading"
        @update:attached="attachedLibraryFiles = $event"
      />
      </div>

      <input
        id="server-edit-tab-scripts"
        v-model="activeTab"
        type="radio"
        name="server-edit-tabs"
        value="scripts"
        autocomplete="off"
        class="tab min-w-max flex-1 whitespace-nowrap"
        :aria-label="tabDirty.scripts ? 'Scripts (unsaved changes)' : 'Scripts'"
      />
      <!-- Scripts -->
      <div v-show="activeTab === 'scripts'" id="server-edit-panel-scripts" role="tabpanel" aria-labelledby="server-edit-tab-scripts" class="tab-content bg-base-100 p-6 flex flex-col gap-6">
      <ServerScriptReview
        v-if="isEdit && !loading && store.current && store.current.id === parseServerId()"
        :key="`script-review-${routeGeneration}`"
        :server-id="store.current.id"
        :disabled="fileActionsBusy || scriptReviewUncertain"
        :before-repair="beforeScriptRepair"
        @repaired="applyScriptRepair"
        @busy="scriptReviewBusy = $event"
        @uncertain="scriptReviewUncertain = true"
      />
      <p v-if="scriptReviewUncertain" class="text-error text-sm" role="alert">Repair may have completed. Reload this page before saving to avoid overwriting it.</p>

      <!-- Run Scripts -->
      <div class="text-sm space-y-2">
        <p>Server scripts only. Game client scripts are not inherited.</p>
        <p class="opacity-70">
          Empty scripts use agent defaults: Install extracts the archive; Start launches the
          resolved executable; Stop terminates the owned process; Uninstall removes the
          installation (stop it first).
        </p>
      </div>
      <RunScripts
        :inert="scriptReviewBusy"
        ref="runScriptsRef"
        editor-type="server"
        :server-configs="serverConfigs"
        :server-config-fields="serverConfigFields"
        :server-library-files="attachedLibraryFiles"
        :custom-vars="true"
        :install="scripts.install"
        :uninstall="scripts.uninstall"
        :play="scripts.play"
        :stop="scripts.stop"
        :query="scripts.query"
        :install-blockly="blockly.install"
        :uninstall-blockly="blockly.uninstall"
        :play-blockly="blockly.play"
        :stop-blockly="blockly.stop"
        :query-blockly="blockly.query"
        @change="scripts = $event"
        @update:blockly="blockly = $event"
      />
      </div>
      </div>

      <!-- Sticky save bar: always visible below the tab panels. -->
      <div class="sticky bottom-0 z-30 flex flex-col gap-2 border-t border-base-300 bg-base-100/95 px-4 py-3 backdrop-blur">
        <div v-if="formError" role="alert" class="alert alert-error text-sm py-2">{{ formError }}</div>
        <div class="flex flex-wrap items-center gap-3">
          <span v-if="formDirty" class="text-xs opacity-70">Unsaved changes</span>
          <div class="flex-1"></div>
          <button type="submit" class="btn btn-primary" :disabled="fileActionsBusy || scriptReviewBusy || scriptReviewUncertain">
            <span v-if="saving" class="loading loading-spinner loading-sm"></span>
            {{ isEdit ? 'Save Changes' : 'Create Server' }}
          </button>
          <button type="button" class="btn btn-ghost" :disabled="saving" @click="cancelForm">Cancel</button>
        </div>
      </div>
    </form>
  </PageLayout>
</template>
