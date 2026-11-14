<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { Server, ServerConfigField } from '../api/servers';
import { useServersStore } from '../stores/servers';
import FormField from './FormField.vue';
import { configFingerprint, formatConfigValue, parseConfigValue, resolveConfigFields } from '../utils/server-config';

const props = defineProps<{ server: Server }>();
const store = useServersStore();
interface ValueRow extends ServerConfigField { id: number; set: boolean; raw: string; }
const rows = ref<ValueRow[]>([]);
const baselineConfig = ref<Record<string, unknown>>({});
const baselineSource = ref('');
const baselineDraft = ref('');
const baselineRows = ref<string[]>([]);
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
const undeclaredCount = computed(() => {
  const keys = new Set(rows.value.map((row) => row.key));
  return Object.keys(baselineConfig.value).filter((key) => !keys.has(key)).length;
});

function reset() {
  baselineConfig.value = Object.fromEntries(Object.entries(latestServer.value.serverConfig ?? {}));
  rows.value = resolveConfigFields(latestServer.value.serverConfigFields, latestServer.value.serverConfig).map((field, id) => {
    const set = Object.hasOwn(baselineConfig.value, field.key);
    return { ...field, id, set, raw: set ? formatConfigValue(field.type, baselineConfig.value[field.key]) : field.type === 'boolean' ? 'false' : '' };
  });
  baselineSource.value = source.value;
  baselineDraft.value = draft.value;
  baselineRows.value = rows.value.map((row) => configFingerprint(row));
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

function rowChanged(row: ValueRow) {
  return configFingerprint(row) !== baselineRows.value[row.id];
}
const validation = computed(() => rows.value.map((row) => row.set && rowChanged(row) ? parseConfigValue(row.type, row.raw) : {}));

async function save() {
  if (saving.value || conflict.value || !dirty.value) return;
  if (source.value !== baselineSource.value) {
    conflict.value = true;
    return;
  }
  attempted.value = true;
  error.value = '';
  saved.value = false;
  if (validation.value.some((result) => result.error)) return;
  const edited = new Set(rows.value.filter(rowChanged).map((row) => row.key));
  const entries: [string, unknown][] = Object.entries(baselineConfig.value).filter(([key]) => !edited.has(key));
  rows.value.forEach((row, index) => {
    if (rowChanged(row) && row.set) entries.push([row.key, validation.value[index]?.value]);
  });
  const config = Object.fromEntries(entries);
  const id = props.server.id;
  expectedSource = configFingerprint([latestServer.value.serverConfigFields ?? null, config]);
  saving.value = true;
  try {
    await store.updateServer(id, { serverConfig: config });
    await nextTick();
    // An external change during the request still requires an explicit reset;
    // successful completion must not silently discard that conflict/draft.
    if (conflict.value || source.value !== expectedSource) {
      conflict.value = true;
      return;
    }
    reset();
    saved.value = true;
  } catch {
    error.value = 'Failed to save configuration. Your changes have been kept; try again.';
  } finally {
    saving.value = false;
    expectedSource = null;
  }
}
</script>

<template>
  <section class="card bg-base-100 shadow-md mb-6" aria-labelledby="server-configuration-title">
    <form class="card-body" @submit.prevent="save">
      <h2 id="server-configuration-title" class="card-title">Server Configuration</h2>
      <p class="text-sm opacity-70">Runtime values for the fields defined in Edit. Uncheck Set value to leave a field unset, rather than saving an empty value. Configuration is not secret storage.</p>
      <p v-if="undeclaredCount" class="text-sm opacity-70">{{ undeclaredCount }} saved value(s) have no field definition and will be preserved.</p>
      <p v-if="!rows.length" class="text-sm py-4">No fields defined. Add field names and types in Edit to enter values here.</p>
      <div v-if="conflict" role="alert" class="alert alert-warning text-sm">Saved configuration or field definitions changed while you were editing. Reset to latest before saving.</div>
      <div v-if="error" role="alert" class="alert alert-error text-sm">{{ error }}</div>
      <fieldset :disabled="saving || conflict" class="flex flex-col gap-4">
        <div v-for="row in rows" :key="row.id" class="border-b border-base-300 pb-4 min-w-0">
          <div class="flex flex-wrap justify-between items-center gap-2">
            <span class="badge badge-ghost">{{ row.type === 'json' ? 'JSON (advanced)' : row.type }}</span>
            <label class="label cursor-pointer justify-start gap-2">
              <input v-model="row.set" :id="`runtime-config-${row.id}-set`" type="checkbox" class="checkbox checkbox-sm" :aria-label="`Set value for ${row.key}`" />
              <span class="label-text">Set value</span>
            </label>
          </div>
          <fieldset :disabled="!row.set">
            <FormField
              v-model="row.raw"
              :id="`runtime-config-${row.id}-value`"
              :name="`serverConfig[${row.id}]`"
              :label="row.key"
              :variant="row.type === 'boolean' ? 'select' : row.type === 'json' ? 'textarea' : 'input'"
              :rows="4"
              :options="[{ value: '', label: 'Choose True or False' }, { value: 'true', label: 'True' }, { value: 'false', label: 'False' }]"
              :error="attempted && row.set ? validation[row.id]?.error : undefined"
            />
          </fieldset>
          <span v-if="!row.set" class="text-xs opacity-70">Unset</span>
        </div>
      </fieldset>
      <div class="flex flex-wrap items-center gap-2">
        <button type="submit" class="btn btn-primary btn-sm" :disabled="saving || conflict || !dirty">
          <span v-if="saving" class="loading loading-spinner loading-xs"></span>
          Save Configuration
        </button>
        <button type="button" class="btn btn-ghost btn-sm" :disabled="saving || (!dirty && !conflict)" @click="reset">Reset to latest</button>
        <span v-if="saved && !dirty" role="status" class="text-sm">Configuration saved.</span>
      </div>
    </form>
  </section>
</template>
