<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { getRepoRevisionManifest, listRepoRevisions, promoteRepoRevision } from '../api/repos';
import type { RepoItemKind, RepoPublicationTarget, RepoRevision, RepoRevisionSelection } from '../api/repos';
import { formatBytes, formatDate } from '../utils/format';

const props = defineProps<{ repoId: number; kind: RepoItemKind; itemId: string; itemName: string; canWrite: boolean; importDisabled?: boolean }>();
const emit = defineEmits<{ publish: [target: RepoPublicationTarget]; changed: []; import: [revision: RepoRevisionSelection] }>();
const items = ref<RepoRevision[]>([]);
const latest = ref<RepoRevision | null>(null);
const nextBefore = ref<number | null>(null);
const cursors = ref<(number | undefined)[]>([undefined]);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const confirmRevision = ref<RepoRevision | null>(null);
const importRevision = ref<RepoRevision | null>(null);
const expectedRevision = ref<number | null>(null);
const manifest = ref<string | null>(null);
const manifestRevision = ref<number | null>(null);
let request = 0;
let inspection = 0;
let promoting = false;
let active = true;

async function load(before?: number, reset = false) {
  const sequence = ++request;
  loading.value = true;
  error.value = '';
  try {
    const result = await listRepoRevisions(props.repoId, props.kind, props.itemId, before);
    if (sequence !== request) return;
    if (result.items.some((item, index) =>
      (before !== undefined && item.revision >= before) ||
      (index > 0 && (item.generation !== result.items[0]?.generation || item.revision >= result.items[index - 1]!.revision)) ||
      (!reset && latest.value && item.generation !== latest.value.generation)) ||
      (result.nextBefore !== null && (!result.items.length || result.nextBefore !== result.items[result.items.length - 1]?.revision))) {
      throw new Error('Invalid revision history');
    }
    if (reset) {
      cursors.value = [undefined];
      latest.value = result.items[0] ?? null;
    }
    items.value = result.items;
    nextBefore.value = result.nextBefore;
    if (!latest.value) error.value = 'No revision history is available for this item.';
  } catch (failure: any) {
    if (sequence !== request) return;
    if (reset) { latest.value = null; items.value = []; nextBefore.value = null; cursors.value = [undefined]; }
    error.value = failure?.response?.status === 404
      ? 'Revision history is unavailable: this repository may be unversioned, or the item may no longer exist.'
      : failure?.response?.data?.message || 'Could not load revision history.';
  } finally {
    if (sequence === request) loading.value = false;
  }
}

async function refresh(message = '') {
  inspection++;
  if (!promoting) busy.value = false;
  confirmRevision.value = null;
  importRevision.value = null;
  manifest.value = null;
  notice.value = message;
  await load(undefined, true);
}

async function older() {
  if (nextBefore.value === null || loading.value) return;
  const cursor = nextBefore.value;
  await load(cursor);
  if (!error.value) {
    cursors.value.push(cursor);
    if (cursors.value.length > 100) cursors.value.shift();
  }
}

async function newer() {
  if (cursors.value.length < 2 || loading.value) return;
  await load(cursors.value[cursors.value.length - 2]);
  if (!error.value) cursors.value.pop();
}

async function inspect(revision: RepoRevision) {
  const sequence = ++inspection;
  busy.value = true;
  error.value = '';
  manifest.value = null;
  try {
    const result = await getRepoRevisionManifest(props.repoId, props.kind, props.itemId, revision);
    if (sequence === inspection) {
      manifestRevision.value = revision.revision;
      manifest.value = JSON.stringify(result, null, 2);
    }
  } catch (failure: any) {
    if (sequence === inspection) error.value = failure?.response?.data?.message || 'Could not load the revision manifest.';
  } finally {
    if (sequence === inspection) busy.value = false;
  }
}

function askPromote(revision: RepoRevision) {
  if (!latest.value) return;
  confirmRevision.value = revision;
  expectedRevision.value = latest.value.revision;
}

function validSelection(revision: RepoRevision) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(revision.generation) &&
    Number.isSafeInteger(revision.revision) && revision.revision > 0 && /^[a-f0-9]{64}$/.test(revision.sha256) &&
    Number.isSafeInteger(revision.size) && revision.size >= 0 && revision.generation === latest.value?.generation;
}

function confirmImport() {
  const revision = importRevision.value;
  if (!revision || !validSelection(revision) || props.importDisabled) return;
  importRevision.value = null;
  emit('import', { generation: revision.generation, revision: revision.revision, sha256: revision.sha256, size: revision.size });
}

async function promote() {
  const revision = confirmRevision.value;
  const expected = expectedRevision.value;
  if (!revision || expected === null || busy.value) return;
  promoting = true;
  busy.value = true;
  error.value = '';
  try {
    await promoteRepoRevision(props.repoId, props.kind, props.itemId, revision, expected);
    if (!active) return;
    emit('changed');
    await refresh('Revision promoted.');
  } catch (failure: any) {
    if (!active) return;
    if (failure?.response?.status === 409) {
      await refresh('The repository changed. History was refreshed; review it before trying again.');
    } else {
      error.value = failure?.response?.data?.message || 'Promotion could not be confirmed. Refresh history before retrying.';
      confirmRevision.value = null;
      latest.value = null;
    }
  } finally {
    promoting = false;
    busy.value = false;
  }
}

onMounted(() => { void refresh(); });
onUnmounted(() => { active = false; request++; inspection++; });
defineExpose({ refresh });
</script>

<template>
  <section class="mt-5 border-t border-base-300 pt-4" aria-label="Repository version history">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h4 class="font-semibold">Version history</h4>
        <p v-if="latest" class="text-sm opacity-70">Current revision: {{ latest.revision }}</p>
      </div>
      <button v-if="canWrite" class="btn btn-sm btn-outline" :disabled="!latest || loading || busy"
        @click="latest && emit('publish', { itemId, generation: latest.generation, expectedLatestRevision: latest.revision })">
        Publish new version
      </button>
    </div>
    <p v-if="notice" role="status" class="text-sm mt-2">{{ notice }}</p>
    <div v-if="error" role="alert" class="alert alert-error text-sm py-2 mt-2">{{ error }}</div>
    <div v-if="loading" role="status" class="text-sm mt-3">Loading history...</div>
    <div v-else-if="items.length" class="mt-3 max-h-72 overflow-y-auto divide-y divide-base-300">
      <div v-for="revision in items" :key="`${revision.generation}:${revision.revision}`" class="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
        <div class="min-w-0">
          <p class="font-medium">Revision {{ revision.revision }} <span v-if="latest?.revision === revision.revision">(current)</span></p>
          <p class="opacity-70">{{ formatDate(revision.createdAt) }} · {{ formatBytes(revision.size) }}</p>
          <p class="font-mono text-xs break-all opacity-70">{{ revision.sha256 }}</p>
        </div>
        <div class="flex gap-2">
          <button class="btn btn-ghost btn-xs" :aria-label="`View revision ${revision.revision} manifest`" :disabled="busy" @click="inspect(revision)">Manifest</button>
          <button v-if="validSelection(revision) && !error" class="btn btn-outline btn-xs" :aria-label="`Import revision ${revision.revision}`" :disabled="busy || importDisabled" @click="importRevision = revision">Import</button>
          <button v-if="canWrite && latest && latest.revision !== revision.revision" class="btn btn-outline btn-xs" :aria-label="`Promote revision ${revision.revision}`" :disabled="busy" @click="askPromote(revision)">Promote</button>
        </div>
      </div>
    </div>
    <div class="flex gap-2 mt-2">
      <button class="btn btn-ghost btn-xs" :disabled="loading || busy || cursors.length < 2" @click="newer">Newer</button>
      <button class="btn btn-ghost btn-xs" :disabled="loading || busy || nextBefore === null" @click="older">Older</button>
      <button class="btn btn-ghost btn-xs" :disabled="loading || busy" @click="refresh()">Refresh</button>
    </div>
    <div v-if="manifest !== null" class="mt-3">
      <div class="flex justify-between gap-2"><h5 class="font-medium text-sm">Revision {{ manifestRevision }} manifest</h5><button class="btn btn-ghost btn-xs" @click="manifest = null">Close</button></div>
      <pre class="max-h-48 overflow-auto text-xs bg-base-200 p-2 whitespace-pre-wrap break-all">{{ manifest }}</pre>
    </div>
    <div v-if="confirmRevision" class="mt-3 border border-warning p-3" role="group" aria-label="Confirm promotion">
      <p class="text-sm">Promote revision {{ confirmRevision.revision }} of {{ itemName }} as a new version? Current revision: {{ expectedRevision }}.</p>
      <div class="flex gap-2 mt-2"><button class="btn btn-ghost btn-sm" :disabled="busy" @click="confirmRevision = null">Cancel</button><button class="btn btn-warning btn-sm" :disabled="busy" @click="promote">Confirm promotion</button></div>
    </div>
    <div v-if="importRevision" class="mt-3 border border-base-300 p-3" role="group" aria-label="Confirm revision import">
      <p class="text-sm">Import revision {{ importRevision.revision }} of {{ itemName }} as a new copy?</p>
      <div class="flex gap-2 mt-2"><button class="btn btn-ghost btn-sm" @click="importRevision = null">Cancel</button><button class="btn btn-primary btn-sm" :disabled="importDisabled || !validSelection(importRevision)" @click="confirmImport">Confirm import</button></div>
    </div>
  </section>
</template>