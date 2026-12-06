<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { Download, Eye, FileArchive } from 'lucide-vue-next';
import { attachLibraryFile, detachLibraryFile, libraryFileIconUrl, listAttachedLibraryFiles, listLibraryFiles } from '../api/library-files';
import type { LibraryFileAttachment, LibraryFileListItem, LibraryFileTarget } from '../api/library-files';
import { useAuthStore } from '../stores/auth';
import { formatBytes } from '../utils/format';
import FormField from './FormField.vue';
import Pagination from './Pagination.vue';

const props = withDefaults(defineProps<{
  target: LibraryFileTarget;
  editable?: boolean;
  disabled?: boolean;
  showDownloads?: boolean;
  layout?: 'list' | 'grid';
}>(), { editable: false, disabled: false, showDownloads: true, layout: 'list' });

const emit = defineEmits<{ 'update:attached': [files: LibraryFileAttachment[]] }>();

const auth = useAuthStore();
const canManage = computed(() => props.editable && auth.user?.role === 'admin');
const targetKey = computed(() => `${props.target.kind}:${props.target.id}`);
const attached = ref<LibraryFileAttachment[]>([]);
const failedIcons = ref<Record<number, boolean>>({});
watch(attached, files => emit('update:attached', files));
const loading = ref(true);
const error = ref('');
const mutationError = ref('');
const busy = ref<number | null>(null);
const search = ref('');
const page = ref(1);
const catalog = ref<LibraryFileListItem[]>([]);
const totalPages = ref(0);
const catalogLoading = ref(false);
const catalogError = ref('');
const catalogRetry = ref(0);
const attachedIds = computed(() => new Set(attached.value.map((file) => file.id)));
const actionsDisabled = computed(() => props.disabled || loading.value || !!error.value || busy.value !== null);
const osLabels = { windows: 'Windows', linux: 'Linux', macos: 'macOS', any: 'Any OS' };
let generation = 0;
let readSequence = 0;
let readController: AbortController | undefined;
let alive = true;

function message(cause: unknown, fallback: string) {
  return (cause as { response?: { data?: { message?: string } } })?.response?.data?.message || fallback;
}

async function loadAttached() {
  readController?.abort();
  const controller = new AbortController();
  readController = controller;
  const sequence = ++readSequence;
  const currentGeneration = generation;
  const target = { ...props.target };
  loading.value = true;
  error.value = '';
  try {
    const result = await listAttachedLibraryFiles(target, controller.signal);
    if (alive && currentGeneration === generation && sequence === readSequence) attached.value = result.items;
  } catch (cause: unknown) {
    if (alive && !controller.signal.aborted && currentGeneration === generation && sequence === readSequence) {
      error.value = message(cause, 'Failed to load attached files.');
    }
  } finally {
    if (alive && currentGeneration === generation && sequence === readSequence) loading.value = false;
  }
}

watch(targetKey, () => {
  generation++;
  attached.value = [];
  failedIcons.value = {};
  busy.value = null;
  mutationError.value = '';
  search.value = '';
  page.value = 1;
  void loadAttached();
}, { immediate: true, flush: 'sync' });

watch(search, () => { page.value = 1; }, { flush: 'sync' });

// Catalog requests never run on public/read-only views. Cleanup also invalidates
// responses from transports which finish after cancellation.
watch([targetKey, canManage, search, page, catalogRetry], async (_, __, onCleanup) => {
  const controller = new AbortController();
  let current = true;
  onCleanup(() => { current = false; controller.abort(); });
  catalog.value = [];
  totalPages.value = 0;
  catalogError.value = '';
  catalogLoading.value = false;
  if (!canManage.value) return;
  catalogLoading.value = true;
  try {
    const result = await listLibraryFiles({ page: page.value, perPage: 10, search: search.value.trim() || undefined }, controller.signal);
    if (!current || !alive) return;
    catalog.value = result.items;
    totalPages.value = result.meta.totalPages;
  } catch (cause: unknown) {
    if (current && alive && !controller.signal.aborted) catalogError.value = message(cause, 'Failed to search the file library.');
  } finally {
    if (current && alive) catalogLoading.value = false;
  }
}, { immediate: true, flush: 'sync' });

async function mutate(file: { id: number }, operation: 'attach' | 'detach') {
  if (!canManage.value || auth.user?.role !== 'admin' || actionsDisabled.value) return;
  if (attachedIds.value.has(file.id) === (operation === 'attach')) return;
  const target = { ...props.target };
  const currentGeneration = generation;
  const key = targetKey.value;
  busy.value = file.id;
  mutationError.value = '';
  try {
    const result = operation === 'attach'
      ? await attachLibraryFile(target, file.id)
      : await detachLibraryFile(target, file.id);
    if (!alive || currentGeneration !== generation || key !== targetKey.value) return;
    if (operation === 'attach' && result) attached.value = [...attached.value.filter((item) => item.id !== file.id), result];
    else attached.value = attached.value.filter((item) => item.id !== file.id);
  } catch (cause: unknown) {
    if (alive && currentGeneration === generation && key === targetKey.value) mutationError.value = message(cause, `Failed to ${operation} file.`);
  } finally {
    if (alive && currentGeneration === generation && key === targetKey.value) busy.value = null;
  }
}

onUnmounted(() => {
  alive = false;
  generation++;
  readController?.abort();
});
</script>

<template>
  <section :class="layout === 'grid' ? '' : 'card bg-base-100 shadow-md'" :aria-labelledby="`files-${targetKey}`">
    <div :class="layout === 'grid' ? 'flex flex-col gap-4' : 'card-body'">
      <h2 :id="`files-${targetKey}`" class="card-title">Files</h2>
      <p v-if="canManage" class="text-sm opacity-70">
        Attachment changes take effect immediately, independently of Save Changes. Detaching keeps the file in the library.
        <router-link to="/files" class="link link-hover">Upload files in the library</router-link>.
      </p>
      <p v-if="loading" role="status" class="text-sm flex items-center gap-2 py-3">
        <span class="loading loading-spinner loading-sm" aria-hidden="true"></span> Loading files...
      </p>
      <div v-else-if="error" role="alert" class="alert alert-error text-sm py-2">
        {{ error }} <button type="button" class="btn btn-sm" @click="loadAttached">Retry</button>
      </div>
      <ul v-else-if="attached.length" :class="layout === 'grid' ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3' : 'divide-y divide-base-300'">
        <li v-for="file in attached" :key="file.id" class="flex gap-3" :class="layout === 'grid' ? 'min-w-0 flex-col rounded-lg border border-base-300 p-4' : 'flex-col py-3 md:flex-row md:items-center'">
          <div class="min-w-0 flex-1">
            <span v-if="layout === 'grid'" class="mb-3 grid size-10 place-items-center rounded-md bg-base-200 text-base-content/60" aria-hidden="true">
              <img v-if="showDownloads && file.downloadUrl && !failedIcons[file.id]" :src="libraryFileIconUrl(file.id)" alt="" class="size-10 rounded-md object-cover" @error="failedIcons[file.id] = true" />
              <FileArchive v-else class="size-5" />
            </span>
            <p class="font-medium break-words">{{ file.name }}</p>
            <p v-if="file.description" class="text-sm opacity-70 whitespace-pre-line break-words">{{ file.description }}</p>
            <p class="text-xs opacity-70 mt-1">{{ osLabels[file.os] }} · {{ formatBytes(file.size) }}</p>
            <span v-if="file.notForDistribution" class="badge badge-outline badge-sm mt-1">Not for Distribution</span>
          </div>
          <div v-if="(showDownloads && file.downloadUrl) || canManage" class="flex flex-wrap gap-2 shrink-0">
            <router-link v-if="layout === 'grid' && target.kind === 'server' && showDownloads && file.downloadUrl" :to="{ name: 'file-view', params: { id: file.id }, query: { server: String(target.id) } }" class="btn btn-sm btn-ghost" :aria-label="`Browse ${file.name}`"><Eye :size="16" aria-hidden="true" /> Browse</router-link>
            <a v-if="showDownloads && file.downloadUrl" :href="file.downloadUrl" download class="btn btn-sm btn-outline" :aria-label="`Download ${file.name}`"><Download v-if="layout === 'grid'" :size="16" aria-hidden="true" />Download</a>
            <button v-if="canManage" type="button" class="btn btn-sm btn-ghost" :disabled="actionsDisabled" :aria-label="`Detach ${file.name}`" @click="mutate(file, 'detach')">{{ busy === file.id ? 'Updating...' : 'Detach' }}</button>
          </div>
        </li>
      </ul>
      <p v-else class="text-sm opacity-70 py-3">No files attached.</p>
      <div v-if="canManage && mutationError" role="alert" class="alert alert-error text-sm py-2">{{ mutationError }}</div>

      <div v-if="canManage" class="border-t border-base-300 pt-4 mt-2">
        <h3 class="font-medium mb-3">Attach from library</h3>
        <fieldset :disabled="disabled">
          <FormField v-model="search" :id="`file-search-${targetKey}`" name="libraryFileSearch" label="Search library files" type="search" placeholder="Search by name" @keydown.enter.prevent />
        </fieldset>
        <p v-if="catalogLoading" role="status" class="text-sm py-3">Searching files...</p>
        <div v-else-if="catalogError" role="alert" class="alert alert-error text-sm py-2 mt-3">
          {{ catalogError }} <button type="button" class="btn btn-sm" :disabled="disabled" @click="catalogRetry++">Retry</button>
        </div>
        <ul v-else-if="catalog.length" class="divide-y divide-base-300 mt-2">
          <li v-for="file in catalog" :key="file.id" class="flex flex-col md:flex-row md:items-center gap-3 py-3">
            <div class="min-w-0 flex-1">
              <p class="font-medium break-words">{{ file.name }}</p>
              <p v-if="file.description" class="text-sm opacity-70 break-words">{{ file.description }}</p>
              <p class="text-xs opacity-70 mt-1">{{ osLabels[file.os] }} · {{ formatBytes(file.size) }}</p>
            </div>
            <span v-if="attachedIds.has(file.id)" class="badge badge-ghost self-start md:self-center">Attached</span>
            <button v-else type="button" class="btn btn-sm btn-outline self-start" :disabled="actionsDisabled" :aria-label="`Attach ${file.name}`" @click="mutate(file, 'attach')">{{ busy === file.id ? 'Attaching...' : 'Attach' }}</button>
          </li>
        </ul>
        <p v-else class="text-sm opacity-70 py-3">No matching library files.</p>
        <fieldset v-if="totalPages > 1" :disabled="disabled || catalogLoading">
          <Pagination :total-pages="totalPages" :current-page="page" @page-change="page = $event" />
        </fieldset>
      </div>
    </div>
  </section>
</template>
