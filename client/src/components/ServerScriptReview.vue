<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { getServerScriptReview, repairServerScript } from '../api/servers';
import type { ScriptReviewItem, ServerScriptReview } from '../api/servers';

const props = defineProps<{ serverId: number; disabled: boolean; beforeRepair: (item: ScriptReviewItem) => boolean }>();
const emit = defineEmits<{ repaired: [item: ScriptReviewItem]; busy: [value: boolean]; uncertain: [] }>();
const review = ref<ServerScriptReview | null>(null);
const selections = ref<Record<string, string>>({});
const acknowledgements = ref<Record<string, boolean>>({});
const error = ref('');
const busy = ref(false);
let active = true;
let refreshGeneration = 0;

async function refresh() {
  const generation = ++refreshGeneration;
  try {
    const result = await getServerScriptReview(props.serverId);
    if (!active || generation !== refreshGeneration) return;
    review.value = result;
    selections.value = {};
    acknowledgements.value = {};
    error.value = '';
  } catch {
    if (!active || generation !== refreshGeneration) return;
    error.value = 'Could not load script review.';
  }
}

async function repair(item: ScriptReviewItem) {
  busy.value = true;
  emit('busy', true);
  try {
    if (!props.beforeRepair(item)) {
      error.value = 'This script has unsaved changes in the editor. Save or discard them before repair.';
      return;
    }
    const repaired = await repairServerScript(props.serverId, {
      operation: item.operation,
      revision: item.revision,
      mappings: item.references.map(reference => ({ blockId: reference.blockId!, value: selections.value[`${item.operation}:${reference.blockId}`] ?? '' })),
      acknowledgeOverwrite: !!acknowledgements.value[item.operation],
    });
    if (!active) return;
    emit('repaired', { ...item, ...repaired });
    await refresh();
  } catch (failure) {
    if (!active) return;
    const status = (failure as { response?: { status?: number; data?: { message?: string } } }).response?.status;
    if (!status || status >= 500) emit('uncertain');
    error.value = status === 409 ? 'The script or file context changed. Refresh review before trying again.'
      : (failure as { response?: { data?: { message?: string } } }).response?.data?.message ?? 'Could not repair script. Refresh before saving the form.';
  } finally {
    busy.value = false;
    if (active) emit('busy', false);
  }
}

onMounted(refresh);
onUnmounted(() => { active = false; });
</script>

<template>
  <section class="space-y-3" aria-label="Script reference review">
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-lg font-semibold">Script Reference Review</h2>
      <button type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="refresh">Refresh</button>
    </div>
    <p v-if="error" class="text-error text-sm" role="alert">{{ error }}</p>
    <p v-if="review?.sourceRepoId" class="text-sm">Imported server references require explicit verification; matching IDs do not establish file identity.</p>
    <template v-if="review">
      <p v-if="!review.operations.some(item => item.needsReview)" class="text-sm opacity-70">No references currently require review.</p>
      <div v-for="item in review.operations.filter(operation => operation.needsReview)" :key="item.operation" class="border-t border-base-300 pt-3 space-y-3">
        <h3 class="font-semibold capitalize">{{ item.operation }}</h3>
        <p v-if="!item.references.length" class="text-warning text-sm">No editable download blocks were found. Review the saved JavaScript manually.</p>
        <div v-for="(reference, index) in item.references" :key="index" class="space-y-1">
          <label class="block text-sm" :for="`${item.operation}-${index}`">{{ reference.kind === 'library' ? 'Library file' : 'Config' }}: {{ reference.value ?? '(missing)' }} (block {{ reference.blockId ?? 'missing ID' }})</label>
          <select :id="`${item.operation}-${index}`" v-model="selections[`${item.operation}:${reference.blockId}`]" class="select select-bordered select-sm w-full max-w-lg" :disabled="busy || !reference.blockId">
            <option value="" disabled>Select a file</option>
            <template v-if="reference.kind === 'library'">
              <option v-for="file in review.files" :key="file.id" :value="String(file.id)">{{ file.name }} ({{ file.originalFilename }}, ID {{ file.id }})</option>
            </template>
            <template v-else>
              <option v-for="config in review.configs.filter(candidate => review!.configs.filter(other => other.name === candidate.name).length === 1)" :key="config.id" :value="config.name">{{ config.name }}</option>
            </template>
          </select>
        </div>
        <div v-if="item.overwriteRequired" class="space-y-2">
          <p class="text-warning text-sm">Saved JavaScript differs from the current workspace or cannot be generated.</p>
          <details class="text-sm"><summary>Compare saved and generated JavaScript</summary><pre class="overflow-auto max-h-40">{{ item.script }}</pre><pre class="overflow-auto max-h-40">{{ item.generatedScript ?? '(generation unavailable)' }}</pre></details>
          <label class="flex items-center gap-2 text-sm"><input v-model="acknowledgements[item.operation]" type="checkbox" class="checkbox checkbox-sm"> Replace the saved JavaScript with generated code</label>
        </div>
        <button type="button" class="btn btn-primary btn-sm" :disabled="disabled || busy || !item.references.length || (item.overwriteRequired && !acknowledgements[item.operation]) || item.references.some(reference => !reference.blockId || !selections[`${item.operation}:${reference.blockId}`])" @click="repair(item)">Repair {{ item.operation }}</button>
      </div>
    </template>
  </section>
</template>