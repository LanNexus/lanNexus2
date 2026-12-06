<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import axios from 'axios';
import { ChevronRight, Download, Eye, FileArchive, Folder, FolderOpen, FolderPlus, Gamepad2, Layers, Link, Pencil, Server as ServerIcon, Trash2, Upload } from 'lucide-vue-next';
import CopyDownloadLink from '../components/CopyDownloadLink.vue';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import Pagination from '../components/Pagination.vue';
import {
  deleteUnlinkedLibraryFiles, getUnlinkedLibraryFileCount, libraryFileIconUrl, libraryFileOSLabels, libraryFileOSOptions, listLibraryFileFilterOptions, listLibraryFiles,
  type LibraryFileListItem, type LibraryFileOS,
} from '../api/library-files';
import { useAuthStore } from '../stores/auth';
import { parseLibraryFolderId, useLibraryFoldersStore } from '../stores/library-folders';
import { formatBytes, formatDate } from '../utils/format';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const folderStore = useLibraryFoldersStore();
const isAdmin = computed(() => auth.user?.role === 'admin');
const selectedFolderId = computed(() => parseLibraryFolderId(route.query.folder));
const selectedFolder = computed(() => folderStore.tree.find(folder => folder.id === selectedFolderId.value));
const showFolders = computed(() => isAdmin.value || folderStore.folders.length > 0 || folderStore.loadError);
const createLocation = computed(() => selectedFolder.value
  ? { name: 'file-create', query: { folder: String(selectedFolder.value.id) } }
  : { name: 'file-create' });
const folderForm = ref<'create' | 'subfolder' | 'rename' | null>(null);
const folderEditor = ref<HTMLFormElement | null>(null);
const folderName = ref('');
const folderError = ref('');
const folderActionError = ref('');
const folderSaving = ref(false);
const deletingUnlinked = ref(false);
const unlinkedCount = ref<number | null>(null);
const unlinkedCountError = ref('');
const unlinkedDeleteMessage = ref('');
const unlinkedDeleteError = ref('');
const unlinkedDeleteDialog = ref<HTMLDialogElement | null>(null);
const search = ref('');
const osFilter = ref('');
const gameFilter = ref('');
const serverFilter = ref('');
const hasFilters = computed(() => !!(search.value.trim() || osFilter.value || gameFilter.value || serverFilter.value));
const filterTargets = ref<LibraryFileListItem['usage']>({ games: [], servers: [] });
const gameOptions = computed(() => [
  { value: '', label: 'All games' },
  ...filterTargets.value.games.map(game => ({ value: game.id, label: game.name })),
]);
const serverOptions = computed(() => [
  { value: '', label: 'All servers' },
  ...filterTargets.value.servers.map(server => ({ value: String(server.id), label: `${server.name} (#${server.id})` })),
]);
const filterError = ref(false);
const currentPage = ref(1);
const pageSize = 20;
const files = ref<LibraryFileListItem[]>([]);
const foldersById = computed(() => new Map(folderStore.tree.map(folder => [folder.id, folder])));
const totalPages = ref(0);
const total = ref(0);
const loading = ref(true);
const loadError = ref('');
const filterController = new AbortController();
let listController: AbortController | undefined;
let requestId = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;
const expandedUsage = ref<Record<number, boolean>>({});
const failedLibraryIcons = ref<Record<number, boolean>>({});

function usageTargets(entry: LibraryFileListItem) {
  return [
    ...entry.usage.games.map(game => ({ kind: 'game' as const, id: game.id, name: game.name, icon: game.icon })),
    ...entry.usage.servers.map(server => ({ kind: 'server' as const, id: server.id, name: server.name, icon: server.icon })),
  ];
}

function visibleUsageTargets(entry: LibraryFileListItem) {
  const targets = usageTargets(entry);
  return expandedUsage.value[entry.id] ? targets : targets.slice(0, 5);
}

function toggleUsage(entryId: number) {
  expandedUsage.value = { ...expandedUsage.value, [entryId]: !expandedUsage.value[entryId] };
}

function libraryPreviewUrl(entryId: number) {
  return failedLibraryIcons.value[entryId] ? null : libraryFileIconUrl(entryId);
}

function markLibraryIconFailed(entryId: number) {
  if (!failedLibraryIcons.value[entryId]) {
    failedLibraryIcons.value = { ...failedLibraryIcons.value, [entryId]: true };
  }
}

function browseFolder(value?: number | null) {
  return router.push({ name: 'file-library', query: value ? { folder: String(value) } : {} });
}

async function openFolderForm(mode: 'create' | 'subfolder' | 'rename') {
  folderForm.value = mode;
  folderName.value = mode === 'rename' ? selectedFolder.value?.name ?? '' : '';
  folderError.value = '';
  await nextTick();
  folderEditor.value?.querySelector('input')?.focus();
}

function messageFor(error: unknown, fallback: string) {
  return axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message || fallback : fallback;
}

async function loadUnlinkedCount() {
  unlinkedCountError.value = '';
  try {
    const result = await getUnlinkedLibraryFileCount();
    if (!disposed) unlinkedCount.value = result.count;
  } catch (error) {
    if (!disposed) unlinkedCountError.value = messageFor(error, 'Could not load unused file count.');
  }
}

function openUnlinkedDeleteDialog() {
  if (!deletingUnlinked.value && unlinkedCount.value !== null && unlinkedCount.value > 0) {
    unlinkedDeleteDialog.value?.showModal();
  }
}

async function removeUnlinkedFiles() {
  const count = unlinkedCount.value;
  if (deletingUnlinked.value || count === null || count === 0) return;
  deletingUnlinked.value = true;
  unlinkedDeleteMessage.value = '';
  unlinkedDeleteError.value = '';
  try {
    const result = await deleteUnlinkedLibraryFiles();
    unlinkedDeleteDialog.value?.close();
    unlinkedDeleteMessage.value = `Removed ${result.deleted} unused ${result.deleted === 1 ? 'file' : 'files'}.`;
    await Promise.all([loadFiles(), loadUnlinkedCount()]);
  } catch (error) {
    unlinkedDeleteError.value = messageFor(error, 'Could not remove unused files.');
  } finally {
    deletingUnlinked.value = false;
  }
}

async function saveFolder() {
  const mode = folderForm.value;
  const current = selectedFolder.value?.id;
  if (folderSaving.value || !mode || (mode !== 'create' && !current)) return;
  folderSaving.value = true;
  folderError.value = '';
  try {
    const saved = await folderStore.saveFolder(folderName.value, {
      id: mode === 'rename' ? current : undefined,
      parentId: mode === 'subfolder' ? current : undefined,
    });
    folderForm.value = null;
    if (mode !== 'rename') await browseFolder(saved);
  } catch (error) {
    folderError.value = messageFor(error, 'Could not save the folder.');
  } finally {
    folderSaving.value = false;
  }
}

async function deleteFolder() {
  const folder = selectedFolder.value;
  if (folderSaving.value || !folder || !window.confirm(`Delete the folder "${folder.name}"? Its files will remain in the library.`)) return;
  folderSaving.value = true;
  folderActionError.value = '';
  try {
    await folderStore.removeFolder(folder.id);
    await browseFolder(folder.parentId);
  } catch (error) {
    folderActionError.value = messageFor(error, 'Could not delete the folder.');
  } finally {
    folderSaving.value = false;
  }
}

async function importFolders() {
  if (folderSaving.value) return;
  folderSaving.value = true;
  folderActionError.value = '';
  try {
    await folderStore.importBrowserFolders();
    if (!disposed) await loadFiles();
  } catch (error) {
    folderActionError.value = messageFor(error, 'Could not import folders from this browser.');
  } finally {
    folderSaving.value = false;
  }
}

async function loadFilterOptions() {
  filterError.value = false;
  try {
    const options = await listLibraryFileFilterOptions(filterController.signal);
    if (!disposed) filterTargets.value = options;
  } catch {
    if (!disposed) filterError.value = true;
  }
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
      page: currentPage.value, perPage: pageSize,
      search: search.value.trim() || undefined,
      os: (osFilter.value || undefined) as LibraryFileOS | undefined,
      gameId: gameFilter.value || undefined,
      serverId: serverFilter.value ? Number(serverFilter.value) : undefined,
      folderId: selectedFolderId.value,
    }, controller.signal);
    if (id !== requestId || disposed) return;
    files.value = result.items;
    total.value = result.meta.total;
    totalPages.value = result.meta.totalPages;
    currentPage.value = result.meta.page;
  } catch (error: unknown) {
    if (id !== requestId || disposed || axios.isCancel(error)) return;
    const message = axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
    loadError.value = message || 'Could not load the file library. Please try again.';
  } finally {
    if (id === requestId && !disposed) loading.value = false;
  }
}

watch([search, osFilter, gameFilter, serverFilter, selectedFolderId], ([, os, game, server, folder], [, oldOS, oldGame, oldServer, oldFolder]) => {
  // Invalidate immediately, including during the search debounce window.
  ++requestId;
  listController?.abort();
  if (searchTimer) clearTimeout(searchTimer);
  currentPage.value = 1;
  loading.value = true;
  loadError.value = '';
  const selectionChanged = os !== oldOS || game !== oldGame || server !== oldServer || folder !== oldFolder;
  searchTimer = setTimeout(() => void loadFiles(), selectionChanged ? 0 : 300);
}, { flush: 'sync' });

function clearFilters() {
  search.value = '';
  osFilter.value = '';
  gameFilter.value = '';
  serverFilter.value = '';
}

function changePage(page: number) {
  currentPage.value = page;
  void loadFiles();
}

watch(selectedFolderId, () => {
  folderForm.value = null;
  folderActionError.value = '';
});

onMounted(() => {
  void loadFiles();
  void loadFilterOptions();
  if (isAdmin.value) void loadUnlinkedCount();
  void folderStore.load();
});
onUnmounted(() => {
  disposed = true;
  if (searchTimer) clearTimeout(searchTimer);
  listController?.abort();
  filterController.abort();
});
</script>

<template>
  <PageLayout title="File Library" subtitle="Shared ZIP downloads for your LAN.">
    <template #actions>
      <div v-if="isAdmin" class="flex flex-wrap gap-2">
        <button type="button" aria-label="Remove unused files" class="btn btn-outline btn-error btn-sm" :disabled="deletingUnlinked || unlinkedCount === null || unlinkedCount === 0" @click="openUnlinkedDeleteDialog">
          <Trash2 class="size-4" aria-hidden="true" /> {{ deletingUnlinked ? 'Removing…' : `Remove unused files (${unlinkedCount ?? '…'})` }}
        </button>
        <RouterLink :to="{ ...createLocation, name: 'file-import' }" class="btn btn-outline btn-sm">
          <Link class="size-4" aria-hidden="true" /> Import from URL
        </RouterLink>
        <RouterLink :to="createLocation" class="btn btn-primary btn-sm">
          <Upload class="size-4" aria-hidden="true" /> Upload file
        </RouterLink>
      </div>
    </template>

    <div class="grid items-start gap-5" :class="{ 'lg:grid-cols-[14rem_minmax(0,1fr)]': showFolders }">
      <aside v-if="showFolders" class="min-w-0 rounded-xl border border-base-300 bg-base-100 p-3">
        <div class="mb-2 flex min-h-8 items-center justify-between gap-2 px-2">
          <h2 class="text-sm font-semibold">Folders</h2>
          <button v-if="isAdmin" type="button" class="btn btn-ghost btn-sm btn-square" title="New folder" aria-label="New folder" :aria-expanded="folderForm === 'create'" :disabled="folderSaving" @click="openFolderForm('create')">
            <FolderPlus class="size-4" aria-hidden="true" />
          </button>
        </div>
        <nav aria-label="File Library folders" class="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
          <button type="button" :aria-current="!selectedFolder ? 'true' : undefined"
            class="flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left text-sm"
            :class="selectedFolder ? 'hover:bg-base-200' : 'bg-primary/10 font-semibold text-primary'"
            @click="browseFolder()">
            <Layers class="size-4 shrink-0" aria-hidden="true" /> All files
          </button>
          <button v-for="folder in folderStore.tree" :key="folder.id" type="button"
            :aria-current="selectedFolder?.id === folder.id ? 'true' : undefined" :title="folder.path"
            class="flex max-w-48 shrink-0 items-center gap-2 rounded-lg py-2 pr-3 text-left text-sm lg:max-w-full"
            :class="selectedFolder?.id === folder.id ? 'bg-primary/10 font-semibold text-primary' : 'hover:bg-base-200'"
            :style="{ paddingInlineStart: `${12 + Math.min(folder.depth, 5) * 10}px` }"
            @click="browseFolder(folder.id)">
            <FolderOpen v-if="selectedFolder?.id === folder.id" class="size-4 shrink-0" aria-hidden="true" />
            <Folder v-else class="size-4 shrink-0 opacity-60" aria-hidden="true" />
            <span class="truncate">{{ folder.name }}</span>
          </button>
        </nav>
        <form v-if="folderForm" ref="folderEditor" class="mt-3 grid grid-cols-1 gap-2 border-t border-base-300 p-2" @submit.prevent="saveFolder">
          <FormField
            v-model="folderName"
            id="library-folder-name"
            :label="folderForm === 'subfolder' ? 'Subfolder name' : 'Folder name'"
            required
            :error="folderError"
            class="min-w-0 [&>input]:w-full [&>input]:min-w-0"
          />
          <div class="flex flex-wrap gap-1">
            <button type="submit" class="btn btn-primary btn-sm" :disabled="folderSaving">{{ folderForm === 'rename' ? 'Save name' : 'Create' }}</button>
            <button type="button" class="btn btn-ghost btn-sm" :disabled="folderSaving" @click="folderForm = null">Cancel</button>
          </div>
        </form>
        <p v-if="folderActionError" role="alert" class="px-2 pt-3 text-xs text-error">{{ folderActionError }}</p>
        <div v-if="folderStore.loadError" class="px-2 pt-3">
          <p role="alert" class="text-xs text-error">Could not load folders.</p>
          <button type="button" class="btn btn-ghost btn-xs mt-1" @click="folderStore.load()">Retry</button>
        </div>
        <button v-if="isAdmin && folderStore.hasBrowserFolders" type="button" class="btn btn-ghost btn-sm mt-2 w-full" :disabled="folderSaving" @click="importFolders">
          Import browser folders
        </button>
      </aside>

      <section aria-label="Library files" class="min-w-0 rounded-xl border border-base-300 bg-base-100">
        <header class="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 px-4 py-3 sm:px-5">
          <div class="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 class="min-w-0 break-words text-lg font-semibold">{{ selectedFolder?.path ?? (selectedFolderId ? 'Folder' : 'All files') }}</h2>
            <span v-if="!loading && !loadError" class="text-xs tabular-nums opacity-60" role="status">{{ total }} {{ total === 1 ? 'file' : 'files' }}</span>
          </div>
          <div v-if="isAdmin && selectedFolder" class="flex gap-1">
            <button type="button" class="btn btn-ghost btn-sm btn-square" title="New subfolder" aria-label="New subfolder" :aria-expanded="folderForm === 'subfolder'" :disabled="folderSaving" @click="openFolderForm('subfolder')">
              <FolderPlus class="size-4" aria-hidden="true" />
            </button>
            <button type="button" class="btn btn-ghost btn-sm btn-square" title="Rename folder" aria-label="Rename folder" :aria-expanded="folderForm === 'rename'" :disabled="folderSaving" @click="openFolderForm('rename')">
              <Pencil class="size-4" aria-hidden="true" />
            </button>
            <button type="button" class="btn btn-ghost btn-sm btn-square hover:text-error" title="Delete folder" aria-label="Delete folder" :disabled="folderSaving" @click="deleteFolder">
              <Trash2 class="size-4" aria-hidden="true" />
            </button>
          </div>
        </header>
        <div class="grid grid-cols-2 gap-3 border-b border-base-300 bg-base-200/40 px-4 py-3 sm:px-5 xl:grid-cols-4">
          <FormField v-model="search" id="library-search" name="search" label="Search files" type="search" placeholder="Search the library…" class="col-span-2 min-w-0 sm:col-span-1" />
          <FormField v-model="osFilter" id="library-os-filter" name="os-filter" label="Operating system" variant="select" :options="[{ value: '', label: 'All OS' }, ...libraryFileOSOptions]" class="min-w-0" />
          <FormField v-model="gameFilter" id="library-game-filter" name="game-filter" label="Game" variant="select" :options="gameOptions" class="min-w-0" />
          <FormField v-model="serverFilter" id="library-server-filter" name="server-filter" label="Server" variant="select" :options="serverOptions" class="min-w-0" />
        </div>
        <div v-if="filterError" role="alert" class="alert alert-error rounded-none">
          <span>Could not load game and server filters.</span>
          <button class="btn btn-sm" @click="loadFilterOptions">Try again</button>
        </div>
        <p v-if="unlinkedDeleteMessage" role="status" class="px-4 py-2 text-sm text-success sm:px-5">{{ unlinkedDeleteMessage }}</p>
        <p v-if="unlinkedDeleteError" role="alert" class="px-4 py-2 text-sm text-error sm:px-5">{{ unlinkedDeleteError }}</p>
        <div v-if="unlinkedCountError" role="alert" class="flex items-center gap-2 px-4 py-2 text-sm text-error sm:px-5">
          <span>{{ unlinkedCountError }}</span>
          <button type="button" class="btn btn-ghost btn-xs" @click="loadUnlinkedCount">Retry</button>
        </div>

        <div :aria-busy="loading">
          <div v-if="loading" role="status" class="flex items-center justify-center gap-3 py-12">
            <span class="loading loading-spinner loading-md" aria-hidden="true"></span>
            <span class="text-sm">Loading files…</span>
          </div>
          <div v-else-if="loadError" role="alert" class="alert alert-error">
            <span>{{ loadError }}</span>
            <button class="btn btn-sm" @click="loadFiles">Try again</button>
          </div>
          <div v-else-if="!files.length" class="px-4 py-12 text-center">
            <FileArchive class="mx-auto mb-3 size-10 opacity-50" aria-hidden="true" />
            <h3 class="font-semibold">{{ hasFilters ? 'No matching files' : selectedFolder ? 'No files in this folder' : selectedFolderId ? 'Folder not available' : 'No files yet' }}</h3>
            <p v-if="hasFilters" class="mt-1 text-sm opacity-70">Try changing your filters.</p>
            <p v-else-if="selectedFolder && isAdmin" class="mt-1 text-sm opacity-70">Upload here or move a file from its Edit page.</p>
            <button v-else-if="selectedFolderId && !selectedFolder" type="button" class="btn btn-ghost btn-sm mt-3" @click="browseFolder()">All files</button>
            <button v-if="hasFilters" class="btn btn-ghost btn-sm mt-3" @click="clearFilters">Clear filters</button>
          </div>
          <template v-else>
            <ul class="divide-y divide-base-300">
              <li v-for="entry in files" :key="entry.id" class="grid grid-cols-1 items-start gap-x-4 gap-y-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_18rem] sm:px-5">
                <div class="flex min-w-0 items-start gap-3">
                  <span class="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-base-200 text-base-content/60" aria-hidden="true">
                    <img v-if="libraryPreviewUrl(entry.id)" :src="libraryPreviewUrl(entry.id) ?? undefined" alt="" class="size-9 rounded-lg object-cover" @error="markLibraryIconFailed(entry.id)" />
                    <FileArchive v-else class="size-4" />
                  </span>
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <h3 class="min-w-0 break-words font-semibold">{{ entry.name }}</h3>
                      <span v-if="entry.notForDistribution" class="badge badge-warning badge-outline badge-sm">Not for distribution</span>
                    </div>
                    <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs opacity-70">
                      <span>{{ libraryFileOSLabels[entry.os] }}</span>
                      <span>{{ formatBytes(entry.size) }} · ZIP</span>
                      <time :datetime="entry.createdAt">{{ formatDate(entry.createdAt) }}</time>
                      <span v-if="!selectedFolderId && entry.folderId && foldersById.has(entry.folderId)" class="inline-flex min-w-0 items-center gap-1">
                        <Folder class="size-3 shrink-0" aria-hidden="true" /> <span class="break-all">{{ foldersById.get(entry.folderId)?.path }}</span>
                      </span>
                    </div>
                    <p class="mt-2 whitespace-pre-wrap break-words text-sm">{{ entry.description }}</p>
                  </div>
                </div>
                <div v-if="entry.usage?.games.length || entry.usage?.servers.length" class="w-full min-w-0 max-w-72 rounded-lg border border-base-300 bg-base-200 p-3">
                  <span class="mb-2 block text-xs font-medium opacity-70">Used by</span>
                  <div class="grid gap-1">
                    <RouterLink
                      v-for="target in visibleUsageTargets(entry)"
                      :key="`${target.kind}-${target.id}`"
                      :to="{ name: target.kind === 'game' ? 'game-detail' : 'server-detail', params: { id: target.id } }"
                      :aria-label="`${target.kind === 'game' ? 'Game' : 'Server'}: ${target.name}`"
                      class="flex min-w-0 items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-base-300"
                    >
                      <span class="grid size-7 shrink-0 place-items-center rounded-md bg-base-100" aria-hidden="true">
                        <img v-if="target.icon" :src="target.icon" alt="" class="size-7 rounded-md object-cover" />
                        <Gamepad2 v-else-if="target.kind === 'game'" class="size-4 text-primary" />
                        <ServerIcon v-else class="size-4 text-secondary" />
                      </span>
                      <span class="min-w-0 flex-1 truncate">{{ target.name }}</span>
                      <ChevronRight class="size-4 shrink-0 opacity-60" aria-hidden="true" />
                    </RouterLink>
                  </div>
                  <button v-if="usageTargets(entry).length > 5" type="button" class="mt-2 text-xs underline underline-offset-2" :aria-expanded="!!expandedUsage[entry.id]" @click="toggleUsage(entry.id)">
                    {{ expandedUsage[entry.id] ? 'Show less' : 'Show more' }}
                  </button>
                </div>
                <div class="col-span-full flex flex-wrap justify-end gap-1">
                  <RouterLink :to="{ ...createLocation, name: 'file-view', params: { id: entry.id } }" class="btn btn-ghost btn-sm" :aria-label="`View ${entry.name}`">
                    <Eye class="size-4" aria-hidden="true" /> View
                  </RouterLink>
                  <RouterLink v-if="isAdmin" :to="{ ...createLocation, name: 'file-edit', params: { id: entry.id } }" class="btn btn-ghost btn-sm btn-square" :title="`Edit ${entry.name}`" :aria-label="`Edit ${entry.name}`">
                    <Pencil class="size-4" aria-hidden="true" />
                  </RouterLink>
                  <CopyDownloadLink :download-url="entry.downloadUrl" :name="entry.name" />
                  <a :href="entry.downloadUrl" class="btn btn-ghost btn-sm" :aria-label="`Download ${entry.name}`">
                    <Download class="size-4" aria-hidden="true" /> Download
                  </a>
                </div>
              </li>
            </ul>
            <div v-if="totalPages > 1" class="overflow-x-auto border-t border-base-300 px-4 py-3">
              <Pagination :total-pages="totalPages" :current-page="currentPage" @page-change="changePage" />
            </div>
          </template>
        </div>
      </section>
    </div>
    <dialog v-if="isAdmin" ref="unlinkedDeleteDialog" class="modal" aria-labelledby="unlinked-delete-title" aria-describedby="unlinked-delete-description" @cancel.prevent="!deletingUnlinked && unlinkedDeleteDialog?.close()">
      <div class="modal-box max-w-md">
        <h2 id="unlinked-delete-title" class="text-lg font-semibold">Remove unused files?</h2>
        <p id="unlinked-delete-description" class="mt-3">
          This will permanently remove {{ unlinkedCount }} unused {{ unlinkedCount === 1 ? 'file' : 'files' }} with no game or server attachments, including their ZIP data. This cannot be undone.
        </p>
        <p v-if="unlinkedDeleteError" role="alert" class="mt-3 text-sm text-error">{{ unlinkedDeleteError }}</p>
        <div class="modal-action">
          <button type="button" aria-label="Cancel removal of unused files" class="btn btn-ghost btn-sm" :disabled="deletingUnlinked" @click="unlinkedDeleteDialog?.close()">Cancel</button>
          <button type="button" aria-label="Confirm removal of unused files" class="btn btn-error btn-sm" :disabled="deletingUnlinked" @click="removeUnlinkedFiles">
            {{ deletingUnlinked ? 'Removing…' : `Remove ${unlinkedCount} ${unlinkedCount === 1 ? 'file' : 'files'}` }}
          </button>
        </div>
      </div>
    </dialog>
  </PageLayout>
</template>
