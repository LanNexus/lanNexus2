<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import axios from 'axios';
import { Download, FileArchive } from 'lucide-vue-next';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import Pagination from '../components/Pagination.vue';
import { listLibraryFiles, uploadLibraryFile, type LibraryFile, type LibraryFileOS } from '../api/library-files';
import { useAuthStore } from '../stores/auth';
import { formatBytes, formatDate } from '../utils/format';

const auth = useAuthStore();
const isAdmin = computed(() => auth.user?.role === 'admin');
const osOptions = [
  { value: 'windows', label: 'Windows' },
  { value: 'linux', label: 'Linux' },
  { value: 'macos', label: 'macOS' },
  { value: 'any', label: 'Any OS' },
];
const osLabels: Record<LibraryFileOS, string> = { windows: 'Windows', linux: 'Linux', macos: 'macOS', any: 'Any OS' };
const search = ref('');
const osFilter = ref('');
const currentPage = ref(1);
const files = ref<LibraryFile[]>([]);
const totalPages = ref(0);
const total = ref(0);
const loading = ref(true);
const loadError = ref('');
let listController: AbortController | undefined;
let requestId = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

function errorMessage(error: unknown, fallback: string) {
  return axios.isAxiosError<{ message?: string }>(error)
    ? error.response?.data?.message || fallback
    : fallback;
}

async function loadFiles() {
  if (searchTimer) clearTimeout(searchTimer);
  listController?.abort();
  const controller = new AbortController();
  listController = controller;
  const id = ++requestId;
  loading.value = true;
  loadError.value = '';
  try {
    const result = await listLibraryFiles({
      page: currentPage.value, perPage: 20,
      search: search.value.trim() || undefined,
      os: (osFilter.value || undefined) as LibraryFileOS | undefined,
    }, controller.signal);
    if (id !== requestId || disposed) return;
    files.value = result.items;
    total.value = result.meta.total;
    totalPages.value = result.meta.totalPages;
    currentPage.value = result.meta.page;
  } catch (error: unknown) {
    if (id !== requestId || disposed || axios.isCancel(error)) return;
    loadError.value = errorMessage(error, 'Could not load the file library. Please try again.');
  } finally {
    if (id === requestId && !disposed) loading.value = false;
  }
}

watch([search, osFilter], ([, os], [, oldOS]) => {
  // Invalidate immediately, including during the search debounce window.
  ++requestId;
  listController?.abort();
  if (searchTimer) clearTimeout(searchTimer);
  currentPage.value = 1;
  loading.value = true;
  loadError.value = '';
  searchTimer = setTimeout(() => void loadFiles(), os !== oldOS ? 0 : 300);
}, { flush: 'sync' });

function changePage(page: number) {
  currentPage.value = page;
  void loadFiles();
}

const showUpload = ref(false);
const draft = reactive({ name: '', description: '', os: '' });
const file = ref<File | null>(null);
const pickerKey = ref(0);
const fieldErrors = reactive({ name: '', description: '', os: '', file: '' });
const uploading = ref(false);
const progress = ref<number | null>(null);
const uploadError = ref('');
const uploadNotice = ref('');
let uploadController: AbortController | undefined;

function selectFile(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null;
  fieldErrors.file = '';
}

async function submitUpload() {
  if (!isAdmin.value || uploading.value) return;
  fieldErrors.name = !draft.name.trim() ? 'Enter a name.' : draft.name.trim().length > 255 ? 'Use 255 characters or fewer.' : '';
  fieldErrors.description = !draft.description.trim() ? 'Enter a description.' : draft.description.trim().length > 10000 ? 'Use 10,000 characters or fewer.' : '';
  fieldErrors.os = !osOptions.some(option => option.value === draft.os) ? 'Choose an operating system.' : '';
  fieldErrors.file = !file.value ? 'Choose a ZIP file.' : !/\.zip$/i.test(file.value.name) ? 'Choose a file with a .zip extension.' : '';
  if (Object.values(fieldErrors).some(Boolean) || !file.value) return;
  uploading.value = true;
  progress.value = null;
  uploadError.value = '';
  uploadNotice.value = '';
  const controller = new AbortController();
  uploadController = controller;
  try {
    await uploadLibraryFile({ file: file.value, name: draft.name, description: draft.description, os: draft.os as LibraryFileOS }, {
      signal: controller.signal,
      onUploadProgress(event) {
        if (event.total) progress.value = Math.min(100, Math.floor(event.loaded / event.total * 100));
      },
    });
    if (disposed) return;
    uploadNotice.value = 'File uploaded. It is now available in the library.';
    draft.name = '';
    draft.description = '';
    draft.os = '';
    file.value = null;
    pickerKey.value++;
    showUpload.value = false;
    currentPage.value = 1;
    void loadFiles();
  } catch (error: unknown) {
    if (disposed) return;
    uploadError.value = `${axios.isCancel(error) ? 'Upload canceled.' : errorMessage(error, 'Upload failed.')} The file may already have been saved if the response was lost. Check the library before uploading again.`;
    void loadFiles();
  } finally {
    uploading.value = false;
    uploadController = undefined;
  }
}

onMounted(() => void loadFiles());
onUnmounted(() => {
  disposed = true;
  ++requestId;
  if (searchTimer) clearTimeout(searchTimer);
  listController?.abort();
  uploadController?.abort();
});
</script>

<template>
  <PageLayout title="File Library" subtitle="Shared ZIP downloads for your LAN.">
    <template #actions>
      <button v-if="isAdmin" class="btn btn-primary btn-sm" :aria-expanded="showUpload" aria-controls="library-upload" :disabled="uploading" @click="showUpload = !showUpload">
        {{ showUpload ? 'Close upload' : 'Upload file' }}
      </button>
    </template>

    <div class="flex flex-col gap-6">
      <div v-if="uploadNotice" role="status" class="alert alert-success text-sm">{{ uploadNotice }}</div>
      <section v-if="isAdmin && showUpload" id="library-upload" class="bg-base-100 rounded-xl p-4 md:p-6" aria-labelledby="upload-heading">
        <h2 id="upload-heading" class="text-lg font-semibold mb-4">Upload a ZIP file</h2>
        <form class="flex flex-col gap-4" @submit.prevent="submitUpload">
          <fieldset :disabled="uploading" class="grid grid-cols-1 md:grid-cols-2 gap-4 min-w-0">
            <FormField v-model="draft.name" id="file-name" name="name" label="Name" required :error="fieldErrors.name" />
            <FormField v-model="draft.os" id="file-os" name="os" label="Operating system" variant="select" :options="[{ value: '', label: 'Choose an OS' }, ...osOptions]" required :error="fieldErrors.os" />
            <FormField v-model="draft.description" id="file-description" name="description" label="Description" variant="textarea" :rows="3" required :error="fieldErrors.description" class="md:col-span-2" />
            <div class="form-control md:col-span-2">
              <label for="library-zip" class="label-text mb-1">ZIP file</label>
              <input id="library-zip" :key="pickerKey" name="file" type="file" accept=".zip,application/zip,application/x-zip-compressed" required class="file-input file-input-bordered w-full" :aria-invalid="fieldErrors.file ? true : undefined" :aria-describedby="fieldErrors.file ? 'zip-help zip-error' : 'zip-help'" @change="selectFile" />
              <span v-if="fieldErrors.file" id="zip-error" class="text-error text-sm mt-1">{{ fieldErrors.file }}</span>
              <p id="zip-help" class="text-sm opacity-70 mt-2">Downloads are public, not secret storage. No application size cap; storage, transfer deadlines, and proxy limits still apply. Leaving this page cancels the request; the file may already have been saved.</p>
            </div>
          </fieldset>
          <div v-if="uploadError" role="alert" class="alert alert-error text-sm">{{ uploadError }}</div>
          <div v-if="uploading" role="status" class="flex flex-col gap-2">
            <p class="text-sm">{{ progress === 100 ? 'Finishing upload — waiting for server confirmation…' : progress === null ? 'Uploading…' : `Uploading… ${progress}%` }}</p>
            <progress class="progress progress-primary w-full" :value="progress === null ? undefined : progress" max="100" aria-label="Upload progress"></progress>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="submit" class="btn btn-primary btn-sm" :disabled="uploading">Upload file</button>
            <button v-if="uploading" type="button" class="btn btn-ghost btn-sm" @click="uploadController?.abort()">Cancel upload</button>
          </div>
        </form>
      </section>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
        <FormField v-model="search" id="library-search" name="search" label="Search files" type="search" placeholder="Search the library…" class="md:col-span-2" />
        <FormField v-model="osFilter" id="library-os-filter" name="os-filter" label="Operating system" variant="select" :options="[{ value: '', label: 'All operating systems' }, ...osOptions]" />
      </div>

      <section :aria-busy="loading" aria-label="Library files" class="min-w-0">
        <div v-if="loading" role="status" class="flex items-center justify-center gap-3 py-12">
          <span class="loading loading-spinner loading-md" aria-hidden="true"></span>
          <span class="text-sm">Loading files…</span>
        </div>
        <div v-else-if="loadError" role="alert" class="alert alert-error">
          <span>{{ loadError }}</span>
          <button class="btn btn-sm" @click="loadFiles">Try again</button>
        </div>
        <div v-else-if="!files.length" class="text-center py-12">
          <FileArchive class="w-10 h-10 mx-auto mb-3 opacity-50" aria-hidden="true" />
          <h2 class="font-semibold">{{ search.trim() || osFilter ? 'No matching files' : 'No files yet' }}</h2>
          <p class="text-sm opacity-70 mt-1">{{ search.trim() || osFilter ? 'Try another search or operating system.' : 'Shared downloads will appear here when an administrator uploads them.' }}</p>
          <button v-if="search || osFilter" class="btn btn-ghost btn-sm mt-3" @click="search = ''; osFilter = ''">Clear filters</button>
        </div>
        <template v-else>
          <p class="text-sm opacity-70 mb-3" role="status">{{ total }} {{ total === 1 ? 'file' : 'files' }}</p>
          <!-- A single list keeps descriptions readable without nesting cards. -->
          <ul class="bg-base-100 rounded-xl divide-y divide-base-300">
            <li v-for="entry in files" :key="entry.id" class="flex flex-col md:flex-row md:items-start gap-4 p-4 md:p-6">
              <div class="flex-1 min-w-0">
                <h2 class="font-semibold break-words">{{ entry.name }}</h2>
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-sm">
                  <span class="badge badge-ghost">{{ osLabels[entry.os] }}</span>
                  <span class="opacity-70">{{ formatBytes(entry.size) }} · ZIP</span>
                  <time :datetime="entry.createdAt" class="opacity-70">{{ formatDate(entry.createdAt) }}</time>
                </div>
                <p class="text-sm whitespace-pre-wrap break-words mt-3">{{ entry.description }}</p>
              </div>
              <a :href="entry.downloadUrl" class="btn btn-outline btn-sm self-start" :aria-label="`Download ${entry.name}`">
                <Download class="w-4 h-4" aria-hidden="true" />Download
              </a>
            </li>
          </ul>
          <div class="overflow-x-auto">
            <Pagination v-if="totalPages > 1" :total-pages="totalPages" :current-page="currentPage" @page-change="changePage" />
          </div>
        </template>
      </section>
    </div>
  </PageLayout>
</template>
