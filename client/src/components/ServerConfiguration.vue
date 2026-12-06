<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { Server, ServerConfigField, ServerConfigOption } from '../api/servers';
import { api } from '../api/axios';
import type { LibraryFileAttachment } from '../api/library-files';
import { useServersStore } from '../stores/servers';
import FormField from './FormField.vue';
import { booleanOptions, configFingerprint, formatConfigValue, parseConfigValue, resolveConfigFields } from '../utils/server-config';

const props = withDefaults(defineProps<{
  server: Server;
  attachedLibraryFiles?: LibraryFileAttachment[];
  canUseRestrictedLibraryFiles?: boolean;
}>(), { attachedLibraryFiles: () => [], canUseRestrictedLibraryFiles: false });
const store = useServersStore();
type ValueRow = ServerConfigField & { id: number; raw: string };
const rows = ref<ValueRow[]>([]);
const baselineConfig = ref<Record<string, unknown>>({});
const baselineSource = ref('');
const baselineDraft = ref('');
const conflict = ref(false);
const saving = ref(false);
const attempted = ref(false);
const error = ref('');
const saved = ref(false);
const hydrated = ref(false);
let expectedSource: string | null = null;
// Read the store immediately: props may still be awaiting Vue's next render
// when a WebSocket update and a click occur in the same turn.
const latestServer = computed(() => store.current?.id === props.server.id ? store.current : props.server);
const source = computed(() => configFingerprint([latestServer.value.serverConfigFields ?? null, latestServer.value.serverConfig]));
const draft = computed(() => configFingerprint(rows.value));
const dirty = computed(() => draft.value !== baselineDraft.value);
const missingValues = computed(() => rows.value.some((row) => !Object.hasOwn(baselineConfig.value, row.key)));
const canSave = computed(() => dirty.value || missingValues.value);
const undeclaredCount = computed(() => {
  const keys = new Set(rows.value.map((row) => row.key));
  return Object.keys(baselineConfig.value).filter((key) => !keys.has(key)).length;
});

function reset() {
  baselineConfig.value = Object.fromEntries(Object.entries(latestServer.value.serverConfig ?? {}));
  rows.value = resolveConfigFields(latestServer.value.serverConfigFields, latestServer.value.serverConfig).map((field, id) => {
    const exists = Object.hasOwn(baselineConfig.value, field.key);
    return { ...field, id, raw: exists ? formatConfigValue(field.type, baselineConfig.value[field.key]) : '' };
  });
  baselineSource.value = source.value;
  baselineDraft.value = draft.value;
  conflict.value = false;
  attempted.value = false;
  error.value = '';
  saved.value = false;
  hydrated.value = true;
}

watch(source, (value) => {
  if (!hydrated.value) {
    reset();
    return;
  }
  if (value === baselineSource.value) return;
  // A matching WebSocket echo may arrive before the PATCH promise resolves.
  if (saving.value && value === expectedSource) return;
  if (dirty.value || saving.value) conflict.value = true;
  else reset();
}, { immediate: true, flush: 'sync' });

const validation = computed(() => rows.value.map((row) => parseConfigValue(
  row.type,
  row.raw,
  row.type === 'dropdown' ? row.options : row.type === 'library-file' ? libraryFileOptions(row) : undefined,
)));

function fieldOptions(row: ValueRow) {
  if (row.type === 'boolean') return booleanOptions;
  if (row.type === 'library-file') {
    return [
      { value: '', label: 'Choose a library file' },
      ...libraryFileOptions(row).map(({ name, value }) => ({ value, label: name })),
    ];
  }
  if (row.type !== 'dropdown') return undefined;
  return [
    { value: '', label: 'Choose an option' },
    ...row.options.map(({ name, value }) => ({ label: name, value: formatConfigValue('dropdown', value) })),
  ];
}

function libraryFileOptions(row: ValueRow): ServerConfigOption[] {
  return props.attachedLibraryFiles
    .filter((file) => props.canUseRestrictedLibraryFiles || file.notForDistribution !== true)
    .map((file) => ({
      name: `${file.name} (${file.originalFilename})`,
      value: selectedLibraryFileUrl(row.raw, file.id) ?? libraryFileUrl(file),
    }));
}

function libraryFileUrl(file: LibraryFileAttachment): string {
  const path = file.downloadUrl ?? `${api.defaults.baseURL}/library-files/${file.id}/download`;
  return new URL(path, window.location.origin).toString();
}

function selectedLibraryFileUrl(value: string, fileId: number): string | undefined {
  try {
    const url = new URL(value);
    return url.pathname.endsWith(`/library-files/${fileId}/download`) ? value : undefined;
  } catch {
    return undefined;
  }
}

async function save() {
  if (saving.value || conflict.value || !canSave.value) return;
  if (source.value !== baselineSource.value) {
    conflict.value = true;
    return;
  }
  attempted.value = true;
  error.value = '';
  saved.value = false;
  if (validation.value.some((result) => result.error)) return;
  const declared = new Set(rows.value.map((row) => row.key));
  const entries: [string, unknown][] = Object.entries(baselineConfig.value).filter(([key]) => !declared.has(key));
  rows.value.forEach((row, index) => {
    entries.push([row.key, validation.value[index]?.value]);
  });
  const config = Object.fromEntries(entries);
  const id = props.server.id;
  expectedSource = configFingerprint([latestServer.value.serverConfigFields ?? null, config]);
  saving.value = true;
  try {
    await store.updateServerConfiguration(id, config);
    await nextTick();
    // An external change during the request still requires an explicit reset;
    // successful completion must not silently discard that conflict/draft.
    if (conflict.value || source.value !== expectedSource) {
      conflict.value = true;
      return;
    }
    reset();
    saved.value = true;
    // A running server keeps its current values until it restarts.
    const current = store.current?.id === id ? store.current : latestServer.value;
    if (current.status === 'running' && current.agentId != null) {
      restartServerId = id;
      restartPrompt.value = true;
    }
  } catch {
    error.value = 'Failed to save configuration. Your changes have been kept; try again.';
  } finally {
    saving.value = false;
    expectedSource = null;
  }
}

const restartPrompt = ref(false);
const restarting = ref(false);
const restartDialog = ref<HTMLDialogElement | null>(null);
let restartServerId: number | null = null;

watch(restartPrompt, async (open) => {
  if (!open) return;
  await nextTick();
  restartDialog.value?.showModal();
});

function dismissRestart() {
  if (restarting.value) return;
  restartPrompt.value = false;
  restartServerId = null;
}

async function confirmRestart() {
  if (restarting.value || restartServerId === null) return;
  restarting.value = true;
  try {
    await store.restartServer(restartServerId);
  } catch {
    error.value = 'Configuration saved, but the restart request failed. Try Restart from the server controls.';
  } finally {
    restarting.value = false;
    restartServerId = null;
    restartPrompt.value = false;
  }
}
</script>

<template>
  <section class="card bg-base-100 shadow-md mb-6" aria-labelledby="server-configuration-title">
    <form class="card-body" @submit.prevent="save">
      <h2 id="server-configuration-title" class="card-title">Server Configuration</h2>
      <p class="text-sm opacity-70">All defined fields require a value. Configuration is not secret storage.</p>
      <p v-if="undeclaredCount" class="text-sm opacity-70">{{ undeclaredCount }} saved value(s) have no field definition and will be preserved.</p>
      <p v-if="!rows.length" class="text-sm py-4">No configuration fields are defined.</p>
      <div v-if="conflict" role="alert" class="alert alert-warning text-sm">Saved configuration or field definitions changed while you were editing. Reset to latest before saving.</div>
      <div v-if="error" role="alert" class="alert alert-error text-sm">{{ error }}</div>
      <fieldset :disabled="saving || conflict" class="flex flex-col gap-3">
        <FormField
          v-for="row in rows"
          :key="row.id"
          v-model="row.raw"
          :id="`runtime-config-${row.id}-value`"
          :name="`serverConfig[${row.id}]`"
          :label="row.key"
          :variant="row.type === 'boolean' || row.type === 'dropdown' || row.type === 'library-file' ? 'select' : row.type === 'json' ? 'textarea' : 'input'"
          :type="row.type === 'number' ? 'number' : 'text'"
          :step="row.type === 'number' ? 'any' : undefined"
          :rows="4"
          :options="fieldOptions(row)"
          horizontal
          required
          :error="attempted || ((row.type === 'dropdown' || row.type === 'library-file') && row.raw) ? validation[row.id]?.error : undefined"
        />
      </fieldset>
      <div class="flex flex-wrap items-center gap-2">
        <button type="submit" class="btn btn-primary btn-sm" :disabled="saving || conflict || !canSave">
          <span v-if="saving" class="loading loading-spinner loading-xs"></span>
          Save Configuration
        </button>
        <button type="button" class="btn btn-ghost btn-sm" :disabled="saving || (!dirty && !conflict)" @click="reset">Reset to latest</button>
        <span v-if="saved && !dirty" role="status" class="text-sm">Configuration saved.</span>
      </div>
    </form>
  </section>

  <Teleport to="body">
    <dialog
      v-if="restartPrompt"
      ref="restartDialog"
      class="modal"
      aria-labelledby="restart-config-title"
      aria-describedby="restart-config-description"
      @cancel.prevent="dismissRestart"
    >
      <div class="modal-box max-w-md">
        <h3 id="restart-config-title" class="font-bold text-lg">Restart server?</h3>
        <p id="restart-config-description" class="mt-3">
          Configuration saved. The running server keeps its current values until it restarts.
          Restart now to apply the new values?
        </p>
        <div class="modal-action">
          <button type="button" class="btn btn-ghost btn-sm" :disabled="restarting" @click="dismissRestart">Not now</button>
          <button type="button" class="btn btn-primary btn-sm" :disabled="restarting" @click="confirmRestart">
            <span v-if="restarting" class="loading loading-spinner loading-xs"></span>
            Restart server
          </button>
        </div>
      </div>
    </dialog>
  </Teleport>
</template>
