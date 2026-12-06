<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import axios from 'axios';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, File, Folder, FolderOpen } from 'lucide-vue-next';
import CopyDownloadLink from '../components/CopyDownloadLink.vue';
import PageLayout from '../components/PageLayout.vue';
import { browseLibraryFile, libraryFileOSLabels, type LibraryZipBrowseResult } from '../api/library-files';
import { formatBytes } from '../utils/format';

function positiveNumber(value: unknown) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

const route = useRoute();
const result = ref<LibraryZipBrowseResult | null>(null);
const loading = ref(true);
const loadError = ref('');
const reload = ref(0);
const fileId = computed(() => positiveNumber(route.params.id));
const currentPath = computed(() => typeof route.query.path === 'string' ? route.query.path : '');
const currentPage = computed(() => positiveNumber(route.query.page) ?? 1);
const originalFolder = computed(() => positiveNumber(route.query.folder));
const sourceServer = computed(() => positiveNumber(route.query.server));
const crumbs = computed(() => {
  const parts = currentPath.value.split('/').filter(Boolean);
  return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') }));
});
const contents = computed(() => result.value?.contents);
const file = computed(() => result.value?.file);
const libraryLocation = computed(() => sourceServer.value ? {
  name: 'server-detail', params: { id: String(sourceServer.value) }, query: { tab: 'files' },
} : ({
  name: 'file-library',
  query: originalFolder.value ? { folder: String(originalFolder.value) } : undefined,
}));

function archiveLocation(path = '', page = 1) {
  return {
    name: 'file-view',
    params: { id: String(fileId.value) },
    query: {
      folder: originalFolder.value ? String(originalFolder.value) : undefined,
      server: sourceServer.value ? String(sourceServer.value) : undefined,
      path: path || undefined,
      page: page > 1 ? String(page) : undefined,
    },
  };
}

watch([fileId, currentPath, currentPage, reload], async ([id, path, page], _, onCleanup) => {
  if (result.value?.file.id !== id) result.value = null;
  loadError.value = '';
  if (!id) {
    loadError.value = 'Invalid library file ID.';
    loading.value = false;
    return;
  }
  loading.value = true;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  try {
    const data = await browseLibraryFile(id, path, page, controller.signal);
    if (!controller.signal.aborted) result.value = data;
  } catch (error: unknown) {
    if (controller.signal.aborted) return;
    const message = axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message : undefined;
    loadError.value = message || 'Could not load the ZIP contents.';
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}, { immediate: true });
</script>

<template>
  <PageLayout :title="file?.name ?? 'ZIP contents'">
    <template #actions>
      <div class="flex flex-wrap gap-2">
        <RouterLink :to="libraryLocation" class="btn btn-ghost btn-sm">
          <ArrowLeft class="size-4" aria-hidden="true" /> {{ sourceServer ? 'Server files' : 'File Library' }}
        </RouterLink>
        <CopyDownloadLink v-if="file" :key="file.id" :download-url="file.downloadUrl" :name="file.name" />
        <a v-if="file" :href="file.downloadUrl" class="btn btn-primary btn-sm">
          <Download class="size-4" aria-hidden="true" /> Download ZIP
        </a>
      </div>
    </template>

    <div v-if="file" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span>{{ libraryFileOSLabels[file.os] }}</span>
      <span>{{ formatBytes(file.size) }} · ZIP</span>
      <span v-if="file.notForDistribution" class="badge badge-outline badge-warning badge-sm">Not for distribution</span>
    </div>
    <p v-if="file?.description" class="whitespace-pre-wrap break-words text-sm opacity-75">{{ file.description }}</p>
    <p v-if="file?.sha1" class="flex flex-wrap gap-x-2 gap-y-1 text-sm">
      <span class="font-medium">SHA-1</span>
      <code class="min-w-0 break-all select-all">{{ file.sha1 }}</code>
    </p>

    <section class="overflow-hidden rounded-xl border border-base-300 bg-base-100" aria-label="ZIP contents" :aria-busy="loading">
      <header class="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 px-4 py-3 sm:px-5">
        <nav aria-label="Folder path" class="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <FolderOpen class="size-4 shrink-0 text-primary" aria-hidden="true" />
          <RouterLink v-if="crumbs.length" :to="archiveLocation()" class="link link-hover">ZIP root</RouterLink>
          <span v-else aria-current="location" class="font-semibold">ZIP root</span>
          <template v-for="(crumb, index) in crumbs" :key="crumb.path">
            <ChevronRight class="size-3 shrink-0 opacity-50" aria-hidden="true" />
            <span v-if="index === crumbs.length - 1" class="break-all font-semibold" aria-current="location">{{ crumb.name }}</span>
            <RouterLink v-else :to="archiveLocation(crumb.path)" class="link link-hover break-all">{{ crumb.name }}</RouterLink>
          </template>
        </nav>
        <span class="badge badge-ghost badge-sm">Read only</span>
      </header>

      <div v-if="loading" role="status" class="flex items-center justify-center gap-3 px-4 py-12 text-sm">
        <span class="loading loading-spinner loading-sm" aria-hidden="true"></span> Reading ZIP directory…
      </div>
      <div v-else-if="loadError" role="alert" class="flex flex-wrap items-center gap-3 p-4 text-sm">
        <span>{{ loadError }}</span>
        <button type="button" class="btn btn-outline btn-sm" @click="reload++">Try again</button>
      </div>
      <p v-else-if="result?.message" role="status" class="px-4 py-8 text-sm">{{ result.message }}</p>
      <template v-else-if="contents">
        <p v-if="contents.skipped" class="border-b border-base-300 bg-base-200/40 px-4 py-2 text-xs opacity-70 sm:px-5">
          {{ contents.skipped }} {{ contents.skipped === 1 ? 'entry has' : 'entries have' }} paths that cannot be shown here.
        </p>
        <ul v-if="contents.items.length" class="divide-y divide-base-300">
          <li v-for="item in contents.items" :key="`${item.kind}:${item.name}`" class="flex items-center justify-between gap-3 px-4 py-2.5 text-sm sm:px-5">
            <RouterLink v-if="item.kind === 'folder'" :to="archiveLocation(currentPath ? `${currentPath}/${item.name}` : item.name)" class="link link-hover flex min-w-0 items-center gap-3 font-medium">
              <Folder class="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span class="min-w-0 break-all">{{ item.name }}</span>
              <ChevronRight class="size-3 shrink-0 opacity-50" aria-hidden="true" />
            </RouterLink>
            <template v-else>
              <span class="flex min-w-0 items-start gap-3">
                <File class="mt-0.5 size-4 shrink-0 opacity-55" aria-hidden="true" />
                <span class="min-w-0 break-all">{{ item.name }}</span>
              </span>
              <span class="shrink-0 tabular-nums opacity-70">{{ formatBytes(item.size) }}</span>
            </template>
          </li>
        </ul>
        <p v-else class="px-4 py-8 text-center text-sm opacity-70">{{ contents.meta.total ? 'No entries on this page.' : 'This folder is empty.' }}</p>
        <div v-if="contents.meta.totalPages > 1 || currentPage > 1" class="flex flex-wrap items-center justify-between gap-3 border-t border-base-300 px-4 py-3 sm:px-5">
          <p class="text-xs tabular-nums opacity-70">Page {{ currentPage }} of {{ Math.max(1, contents.meta.totalPages) }}</p>
          <div class="flex gap-2">
            <RouterLink v-if="currentPage > 1" :to="archiveLocation(currentPath, Math.min(currentPage - 1, Math.max(1, contents.meta.totalPages)))" class="btn btn-outline btn-sm">
              <ChevronLeft class="size-4" aria-hidden="true" /> Previous
            </RouterLink>
            <RouterLink v-if="currentPage < contents.meta.totalPages" :to="archiveLocation(currentPath, currentPage + 1)" class="btn btn-outline btn-sm">
              Next <ChevronRight class="size-4" aria-hidden="true" />
            </RouterLink>
          </div>
        </div>
      </template>
    </section>
  </PageLayout>
</template>
