<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import axios from 'axios';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import {
  deleteLibraryFile, getLibraryFile, importLibraryFile, libraryFileOSOptions, updateLibraryFile, uploadLibraryFile,
  type LibraryFileOS, type ManagedLibraryFile,
} from '../api/library-files';
import { parseLibraryFolderId, useLibraryFoldersStore } from '../stores/library-folders';

const route = useRoute();
const router = useRouter();
const folderStore = useLibraryFoldersStore();
const isEdit = computed(() => route.name === 'file-edit');
const isImport = computed(() => route.name === 'file-import');
const editing = ref<ManagedLibraryFile | null>(null);
const draft = reactive({ name: '', description: '', os: '' });
const sourceUrl = ref('');
const sourceError = ref('');
const notForDistribution = ref(false);
const folderId = ref('');
const folderOptions = computed(() => [
  { value: '', label: 'No folder' },
  ...folderStore.tree.map(folder => ({ value: String(folder.id), label: folder.path })),
]);
function libraryLocation(id?: number | null) {
  return id ? { name: 'file-library', query: { folder: String(id) } } : { name: 'file-library' };
}
const backLocation = computed(() => libraryLocation(parseLibraryFolderId(route.query.folder)));
const file = ref<File | null>(null);
const fieldErrors = reactive({ name: '', description: '', os: '', file: '' });
const loading = ref(false);
const loadError = ref('');
const uploading = ref(false);
const deleting = ref(false);
const progress = ref<number | null>(null);
const uploadError = ref('');
let operationController: AbortController | undefined;

const changedDetails = computed(() => {
  const details = {
    name: draft.name.trim(), description: draft.description.trim(), os: draft.os as LibraryFileOS,
  };
  const destination = parseLibraryFolderId(folderId.value);
  const entry = editing.value;
  if (!entry) return { ...details, folderId: destination };
  return {
    name: details.name !== entry.name.trim() ? details.name : undefined,
    description: details.description !== entry.description.trim() ? details.description : undefined,
    os: details.os !== entry.os ? details.os : undefined,
    folderId: (destination ?? null) !== entry.folderId ? destination ?? null : undefined,
    notForDistribution: notForDistribution.value !== entry.notForDistribution ? notForDistribution.value : undefined,
  };
});
const hasChanges = computed(() => !!file.value || Object.values(changedDetails.value).some(value => value !== undefined));

function errorMessage(error: unknown, fallback: string) {
  return axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message || fallback : fallback;
}

watch([() => route.name, () => route.params.id], async ([name, rawId], _, onCleanup) => {
  if (name !== 'file-edit' && name !== 'file-create' && name !== 'file-import') return;
  const controller = new AbortController();
  onCleanup(() => {
    controller.abort();
    operationController?.abort();
    operationController = undefined;
  });
  editing.value = null;
  Object.assign(draft, { name: '', description: '', os: name === 'file-import' ? 'any' : '' });
  Object.assign(fieldErrors, { name: '', description: '', os: '', file: '' });
  file.value = null;
  sourceUrl.value = '';
  sourceError.value = '';
  notForDistribution.value = false;
  uploadError.value = '';
  uploading.value = false;
  deleting.value = false;
  loadError.value = '';
  loading.value = false;
  folderId.value = backLocation.value.query?.folder ?? '';
  if (name !== 'file-edit') return;

  const id = Number(rawId);
  if (typeof rawId !== 'string' || !/^\d+$/.test(rawId) || !Number.isSafeInteger(id) || id < 1) {
    loadError.value = 'Invalid library file ID.';
    return;
  }

  loading.value = true;
  try {
    const entry = await getLibraryFile(id, controller.signal);
    if (controller.signal.aborted) return;
    editing.value = entry;
    Object.assign(draft, { name: entry.name, description: entry.description, os: entry.os });
    folderId.value = entry.folderId == null ? '' : String(entry.folderId);
    notForDistribution.value = entry.notForDistribution;
  } catch (error: unknown) {
    if (!controller.signal.aborted) loadError.value = errorMessage(error, 'Could not load the library file.');
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}, { immediate: true });

onMounted(() => void folderStore.load());

function selectFile(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null;
  fieldErrors.file = '';
}

async function submitUpload() {
  if (loading.value || loadError.value || uploading.value || deleting.value) return;
  const entry = editing.value;
  const importing = isImport.value;
  if (isEdit.value && (!entry || !hasChanges.value)) return;
  uploadError.value = '';
  const name = draft.name.trim();
  const description = draft.description.trim();
  const url = sourceUrl.value.trim();
  sourceError.value = '';
  if (importing) {
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || url.length > 8192) {
        throw new Error('Invalid download URL');
      }
    } catch {
      sourceError.value = 'Enter a direct HTTP or HTTPS download URL without credentials.';
    }
  }
  fieldErrors.name = !name && !importing ? 'Enter a name.' : name.length > 255 ? 'Use 255 characters or fewer.' : '';
  fieldErrors.description = !description && !importing ? 'Enter a description.' : description.length > 10000 ? 'Use 10,000 characters or fewer.' : '';
  fieldErrors.os = !libraryFileOSOptions.some(option => option.value === draft.os) ? 'Choose an operating system.' : '';
  const selectedFile = file.value;
  fieldErrors.file = selectedFile && !/\.zip$/i.test(selectedFile.name) ? 'Choose a file with a .zip extension.' : '';
  if (!entry && !importing && !selectedFile) fieldErrors.file = 'Choose a ZIP file.';
  if (sourceError.value || Object.values(fieldErrors).some(Boolean)) return;

  uploading.value = true;
  progress.value = null;
  const controller = new AbortController();
  operationController = controller;
  try {
    const options: NonNullable<Parameters<typeof uploadLibraryFile>[1]> = {
      signal: controller.signal,
      onUploadProgress(event) {
        if (!controller.signal.aborted && event.total) progress.value = Math.min(100, Math.floor(event.loaded / event.total * 100));
      },
    };
    const metadata = {
      os: draft.os as LibraryFileOS,
      folderId: parseLibraryFolderId(folderId.value),
      notForDistribution: notForDistribution.value || undefined,
    };
    let saved: ManagedLibraryFile;
    if (entry) {
      saved = await updateLibraryFile(entry.id, { ...changedDetails.value, file: selectedFile ?? undefined }, options);
    } else if (importing) {
      saved = await importLibraryFile({ ...metadata, name: name || undefined, description: description || undefined, sourceUrl: url }, controller.signal);
    } else if (selectedFile) {
      saved = await uploadLibraryFile({ ...metadata, file: selectedFile, name, description }, options);
    } else {
      return;
    }
    if (operationController !== controller) return;
    await router.push(libraryLocation(saved.folderId));
  } catch (error: unknown) {
    if (operationController !== controller) return;
    const fallback = entry ? 'Update failed.' : importing ? 'Import failed.' : 'Upload failed.';
    const failure = axios.isCancel(error) ? 'Request canceled.' : errorMessage(error, fallback);
    uploadError.value = axios.isAxiosError(error) && error.response
      ? failure
      : `${failure} The file may already have been saved if the response was lost. Check the library before trying again.`;
  } finally {
    if (operationController === controller) {
      uploading.value = false;
      operationController = undefined;
    }
  }
}

async function removeFile() {
  const entry = editing.value;
  if (!entry || uploading.value || deleting.value) return;
  if (!window.confirm(`Delete "${entry.name}" permanently? This also removes its game and server attachments. Install scripts using this file will no longer be able to download it.`)) return;
  deleting.value = true;
  uploadError.value = '';
  const controller = new AbortController();
  operationController = controller;
  try {
    await deleteLibraryFile(entry.id, controller.signal);
    if (operationController === controller) await router.push(backLocation.value);
  } catch (error: unknown) {
    if (operationController === controller) uploadError.value = errorMessage(error, 'Could not delete the library file. Check the library before trying again.');
  } finally {
    if (operationController === controller) {
      deleting.value = false;
      operationController = undefined;
    }
  }
}
</script>

<template>
  <PageLayout :title="isEdit ? 'Edit library file' : isImport ? 'Import from URL' : 'Upload library file'">
    <template #actions>
      <RouterLink :to="backLocation" class="btn btn-ghost btn-sm">Back to File Library</RouterLink>
    </template>
    <div v-if="loading" role="status" class="flex items-center gap-3 py-8">
      <span class="loading loading-spinner loading-md" aria-hidden="true"></span>
      <span class="text-sm">Loading file…</span>
    </div>
    <div v-else-if="loadError" role="alert" class="alert alert-error">{{ loadError }}</div>
    <form v-else class="flex flex-col gap-4 bg-base-100 rounded-xl p-4 md:p-6" @submit.prevent="submitUpload">
      <fieldset :disabled="uploading || deleting" class="grid grid-cols-1 md:grid-cols-2 gap-4 min-w-0">
        <FormField v-if="isImport" v-model="sourceUrl" id="file-source-url" name="source-url" label="Direct ZIP download URL" type="url" placeholder="https://example.com/file.zip" required :error="sourceError" class="md:col-span-2" />
        <label v-else-if="editing?.sourceUrl" for="file-saved-source" class="form-control md:col-span-2">
          <span class="label-text">Source URL</span>
          <input id="file-saved-source" type="text" readonly :value="editing.sourceUrl" class="input input-bordered" />
        </label>
        <FormField v-model="draft.name" id="file-name" name="name" :label="isImport ? 'Name (optional)' : 'Name'" :required="!isImport" :error="fieldErrors.name" />
        <FormField v-model="draft.os" id="file-os" name="os" label="Operating system" variant="select" :options="[{ value: '', label: 'Choose an OS' }, ...libraryFileOSOptions]" required :error="fieldErrors.os" />
        <div>
          <FormField v-model="folderId" id="file-folder" name="folder" label="Folder" variant="select" :options="folderOptions" />
          <button v-if="folderStore.loadError" type="button" class="btn btn-ghost btn-xs mt-1" @click="folderStore.load()">Could not load folders. Retry</button>
        </div>
        <label class="flex items-center gap-3 rounded-lg border border-base-300 px-3 py-2">
          <input v-model="notForDistribution" type="checkbox" class="toggle toggle-warning toggle-sm shrink-0" />
          <span>
            <span class="block text-sm font-medium">Not for distribution</span>
            <span class="block text-xs opacity-70">Only admins can browse this file. Direct download links and exports still work.</span>
          </span>
        </label>
        <FormField v-model="draft.description" id="file-description" name="description" :label="isImport ? 'Description (optional)' : 'Description'" variant="textarea" :rows="3" :required="!isImport" :error="fieldErrors.description" class="md:col-span-2" />
        <div v-if="!isImport" class="form-control md:col-span-2">
          <label for="library-zip" class="label-text mb-1">{{ isEdit ? 'Replacement ZIP (optional)' : 'ZIP file' }}</label>
          <input id="library-zip" :key="route.path" name="file" type="file" accept=".zip,application/zip,application/x-zip-compressed" :required="!isEdit" class="file-input file-input-bordered w-full" :aria-invalid="fieldErrors.file ? true : undefined" :aria-describedby="fieldErrors.file ? 'zip-help zip-error' : 'zip-help'" @change="selectFile" />
          <span v-if="fieldErrors.file" id="zip-error" class="text-error text-sm mt-1">{{ fieldErrors.file }}</span>
          <p v-if="isEdit" id="zip-help" class="text-sm opacity-70 mt-2">Leave empty to keep the existing ZIP. A replacement updates all downloads and attachments for this entry.</p>
          <p v-else id="zip-help" class="text-sm opacity-70 mt-2">Downloads are public. Leaving this page cancels the request; the file may already have been saved.</p>
        </div>
      </fieldset>
      <div v-if="uploadError" role="alert" class="alert alert-error text-sm">{{ uploadError }}</div>
      <div v-if="uploading && isImport" role="status" class="flex items-center gap-2 text-sm">
        <span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
        Downloading and importing the ZIP…
      </div>
      <div v-else-if="uploading && file" role="status" class="flex flex-col gap-2">
        <p class="text-sm">{{ progress === 100 ? 'Finishing upload — waiting for server confirmation…' : progress === null ? 'Uploading…' : `Uploading… ${progress}%` }}</p>
        <progress class="progress progress-primary w-full" :value="progress === null ? undefined : progress" max="100" aria-label="Upload progress"></progress>
      </div>
      <div class="flex flex-wrap gap-2">
        <button type="submit" class="btn btn-primary btn-sm" :disabled="uploading || deleting || (isEdit && !hasChanges)">{{ isEdit ? (uploading && !file ? 'Saving…' : 'Save changes') : isImport ? 'Import file' : 'Upload file' }}</button>
        <button v-if="uploading && (file || isImport)" type="button" class="btn btn-ghost btn-sm" @click="operationController?.abort()">{{ isImport ? 'Cancel import' : 'Cancel upload' }}</button>
        <RouterLink v-if="!uploading && !deleting" :to="backLocation" class="btn btn-ghost btn-sm">Cancel</RouterLink>
        <button v-if="editing" type="button" class="btn btn-outline btn-error btn-sm sm:ml-auto" :disabled="uploading || deleting" @click="removeFile">
          {{ deleting ? 'Deleting…' : 'Delete file' }}
        </button>
      </div>
    </form>
  </PageLayout>
</template>
