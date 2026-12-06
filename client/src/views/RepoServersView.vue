<script setup lang="ts">
import { onMounted, onUnmounted, ref, computed, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { storeToRefs } from 'pinia';
import { Check, Server, Trash2, Upload, X } from 'lucide-vue-next';
import { useReposStore } from '../stores/repos';
import { useRepoImportsStore } from '../stores/repo-imports';
import { useAuthStore } from '../stores/auth';
import { listServers } from '../api/servers';
import type { Server as LocalServer } from '../api/servers';
import type { RemoteServerSummary, RemoteServerDetail, RepoPublicationTarget } from '../api/repos';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';
import RepoImportProgress from '../components/RepoImportProgress.vue';
import RepoCompatibilityWarning from '../components/RepoCompatibilityWarning.vue';
import { useRepoImportCompatibility } from '../composables/useRepoImportCompatibility';
import RepoUploadConnectionStatus from '../components/RepoUploadConnectionStatus.vue';
import RepoUploadProgress from '../components/RepoUploadProgress.vue';
import RepoRevisionHistory from '../components/RepoRevisionHistory.vue';
import { formatBytes, formatDate } from '../utils/format';

const router = useRouter();
const route = useRoute();
const store = useReposStore();
const imports = useRepoImportsStore();
const auth = useAuthStore();

const { current: repo, remoteServers, remoteServerMeta, remoteServerLoading, healthMap } =
  storeToRefs(store);

const repoId = computed(() => Number(route.params.id));
const health = computed(() =>
  Number.isFinite(repoId.value) ? healthMap.value[repoId.value] : undefined,
);

const repoLoading = ref(false);
const repoError = ref('');
const remoteError = ref('');
const successMessage = ref('');
const currentPage = ref(1);
const searchInput = ref('');
const repoUploadJobs = computed(() => store.uploadJobs
  .filter(job => job.kind === 'server')
  .filter(job => job.repoId === repoId.value && !store.dismissedUploadIds.includes(job.id))
  .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') ||
    b.createdAt.localeCompare(a.createdAt)));

// Write access is gated on the repo having a stored upload token.
const canWrite = computed(() => auth.user?.role === 'admin' && Boolean(repo.value?.hasAuthToken));

// Details modal state
const showDetails = ref(false);
const detailsLoading = ref(false);
const selectedServer = ref<RemoteServerDetail | null>(null);
const history = ref<InstanceType<typeof RepoRevisionHistory> | null>(null);

// Upload modal state. Local servers are fetched directly from the API (not the
// global servers store) so this search never leaks into the Servers page.
const showUpload = ref(false);
const uploadSearch = ref('');
const uploadServers = ref<LocalServer[]>([]);
const uploadLoading = ref(false);
const selectedLocalServer = ref<LocalServer | null>(null);
const uploadError = ref('');
const uploadTarget = ref<RepoPublicationTarget | null>(null);
const processedTargetJobs = new Set<string>();

// Remove confirmation state
const showRemove = ref(false);
const removingServer = ref<RemoteServerSummary | null>(null);
const removeError = ref('');

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let uploadDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let uploadRequestId = 0;

async function loadRemoteServers() {
  remoteError.value = '';
  try {
    await store.fetchRemoteServers(repoId.value, { page: currentPage.value });
  } catch (e: any) {
    remoteError.value = e?.response?.data?.message || 'Failed to load servers from this repository.';
  }
}

async function loadRepo() {
  repoLoading.value = true;
  repoError.value = '';
  store.clearRemoteServers();
  void store.fetchUploadJobs(repoId.value);
  try {
    const loaded = await store.fetchRepo(repoId.value);
    if (!loaded) {
      repoError.value = 'Repository not found.';
      return;
    }
    if (!healthMap.value[repoId.value]) void store.fetchHealth(repoId.value);
    await loadRemoteServers();
  } catch (e: any) {
    repoError.value = e?.response?.data?.message || 'Failed to load repository.';
  } finally {
    repoLoading.value = false;
  }
}

function onSearchInput() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    currentPage.value = 1;
    successMessage.value = '';
    store.setRemoteServerSearch(searchInput.value.trim());
    loadRemoteServers();
  }, 300);
}

function handlePageChange(page: number) {
  currentPage.value = page;
  successMessage.value = '';
  loadRemoteServers();
}

function statusBadgeClass(status: string | null | undefined): string {
  const normalized = (status || '').toLowerCase();
  if (['running', 'online', 'active'].includes(normalized)) return 'badge-success';
  if (['starting', 'stopping', 'installing'].includes(normalized)) return 'badge-warning';
  if (['failed', 'error', 'offline'].includes(normalized)) return 'badge-error';
  return 'badge-ghost';
}

async function openDetails(server: RemoteServerSummary) {
  selectedServer.value = server as RemoteServerDetail;
  showDetails.value = true;
  detailsLoading.value = true;
  try {
    const detail = await store.fetchRemoteServer(repoId.value, server.id);
    if (detail) selectedServer.value = { ...detail, size: detail.size || server.size };
  } finally {
    detailsLoading.value = false;
  }
}

async function refreshSelectedServer(refreshList = true) {
  const id = repoId.value;
  const server = selectedServer.value;
  if (!server) return;
  if (refreshList) await loadRemoteServers();
  const detail = await store.fetchRemoteServer(id, server.id);
  if (detail && id === repoId.value && showDetails.value && selectedServer.value?.id === server.id) {
    selectedServer.value = { ...detail, size: detail.size || server.size };
  }
}

function closeDetails() {
  cancelImport();
  showDetails.value = false;
  selectedServer.value = null;
}

const { pending: importWarning, busyId: importBusyId, error: importError,
  check: importSelected, confirm: confirmImport, cancel: cancelImport } = useRepoImportCompatibility<RemoteServerSummary>(
  repoId, () => String(route.params.id), () => `${auth.user?.id ?? ''}:${auth.user?.role ?? ''}`, 'server',
  (id, server, revision) => imports.start(id, 'server', server, revision),
  (server) => { if (selectedServer.value?.id === server.id) closeDetails(); },
);

// ── Upload flow ───────────────────────────────────────────────────────────

async function loadLocalServers() {
  // Ignore responses from superseded requests (rapid typing in the search box).
  const requestId = ++uploadRequestId;
  uploadLoading.value = true;
  try {
    const result = await listServers({
      search: uploadSearch.value.trim() || undefined,
      page: 1,
      perPage: 100,
    });
    if (requestId !== uploadRequestId) return;
    uploadServers.value = result.items;
  } catch {
    if (requestId === uploadRequestId) {
      uploadServers.value = [];
      uploadError.value = 'Could not load local servers.';
    }
  } finally {
    if (requestId === uploadRequestId) uploadLoading.value = false;
  }
}

function onUploadSearchInput() {
  if (uploadDebounceTimer) clearTimeout(uploadDebounceTimer);
  uploadDebounceTimer = setTimeout(() => {
    void loadLocalServers();
  }, 300);
}

function openUpload(target?: RepoPublicationTarget) {
  uploadSearch.value = '';
  uploadError.value = '';
  selectedLocalServer.value = null;
  uploadServers.value = [];
  uploadTarget.value = target ?? null;
  showUpload.value = true;
  void loadLocalServers();
}

function closeUpload() {
  showUpload.value = false;
  selectedLocalServer.value = null;
  uploadError.value = '';
  uploadSearch.value = '';
  uploadTarget.value = null;
  // Invalidate any in-flight search response so it cannot repopulate the list
  // after the modal closes.
  uploadRequestId += 1;
  if (uploadDebounceTimer) clearTimeout(uploadDebounceTimer);
}

async function confirmUpload() {
  const server = selectedLocalServer.value;
  const id = repoId.value;
  if (!server || store.isUploadingServer(id, String(server.id))) return;
  uploadError.value = '';
  try {
    const job = await store.uploadServerToRepo(id, String(server.id), uploadTarget.value ?? undefined);
    if (!job || id !== repoId.value || selectedLocalServer.value?.id !== server.id) return;
    closeUpload();
  } catch (e: any) {
    if (id === repoId.value && selectedLocalServer.value?.id === server.id) {
      if (e?.response?.status === 409 && uploadTarget.value) {
        closeUpload();
        void history.value?.refresh('The repository changed. History was refreshed; choose the target again.');
        return;
      }
      uploadError.value = e?.response?.data?.message ||
        'Could not confirm the upload was accepted. Check upload status before trying again.';
    }
  }
}

watch(
  () => repoUploadJobs.value.filter(job => job.status === 'succeeded').map(job => job.id).sort().join(','),
  (completed, previous) => {
    if (completed && completed !== previous && auth.user?.role === 'admin') void loadRemoteServers();
  },
);

watch(repoUploadJobs, (jobs) => {
  for (const job of jobs) {
    if (!job.target || job.status === 'running' || processedTargetJobs.has(job.id)) continue;
    if (job.target.itemId !== selectedServer.value?.id || !showDetails.value || !history.value) continue;
    processedTargetJobs.add(job.id);
    if (job.status === 'succeeded' || job.error?.code === 'CONFLICT') {
      void history.value?.refresh(job.status === 'succeeded'
        ? 'New version published.'
        : 'The repository changed. History was refreshed; choose the target again.');
      if (job.status === 'succeeded') void refreshSelectedServer(false);
    }
  }
});

watch(() => auth.user?.role, (role) => {
  if (role === 'admin') return;
  closeUpload();
  uploadServers.value = [];
});

// ── Remove flow ───────────────────────────────────────────────────────────

function askRemove(server: RemoteServerSummary) {
  removingServer.value = server;
  removeError.value = '';
  showRemove.value = true;
}

function closeRemove() {
  showRemove.value = false;
  removingServer.value = null;
  removeError.value = '';
}

async function confirmRemove() {
  const server = removingServer.value;
  if (!server) return;
  removeError.value = '';
  try {
    await store.removeServerFromRepo(repoId.value, server.id);
    closeRemove();
    successMessage.value = `"${server.name}" was removed from the repository.`;
    // Removing the only server on a page would leave the user on an empty page.
    if (remoteServers.value.length === 1 && currentPage.value > 1) {
      currentPage.value -= 1;
    }
    await loadRemoteServers();
  } catch (e: any) {
    removeError.value =
      e?.response?.data?.message || 'Failed to remove server from the repository.';
  }
}

onMounted(() => {
  if (auth.user?.role !== 'admin') {
    router.replace('/');
    return;
  }
  if (!Number.isFinite(repoId.value) || repoId.value <= 0) {
    router.replace('/repos');
    return;
  }
  loadRepo();
});

// Route reuse: navigating between two repo server lists does not remount this view.
watch(
  () => route.params.id,
  async (newId, oldId) => {
    if (newId === oldId) return;
    if (!Number.isFinite(repoId.value) || repoId.value <= 0) return;
    currentPage.value = 1;
    searchInput.value = '';
    store.setRemoteServerSearch('');
    importError.value = '';
    successMessage.value = '';
    closeDetails();
    closeUpload();
    closeRemove();
    await loadRepo();
  },
);

onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
  if (uploadDebounceTimer) clearTimeout(uploadDebounceTimer);
});
</script>

<template>
  <PageLayout :loading="repoLoading">
    <template #title>{{ repo?.name || 'Repository Servers' }}</template>
    <template #subtitle>
      <div class="flex flex-wrap items-center gap-2">
        <span v-if="repo" class="font-mono">{{ repo.baseUrl }}</span>
        <span v-else>Browse and import servers from a remote lanNexus2 repository</span>
        <span
          v-if="health"
          class="badge badge-sm"
          :class="health.reachable ? 'badge-success' : 'badge-error'"
        >
          {{ health.reachable ? 'Online' : 'Offline' }}
        </span>
      </div>
    </template>

    <template #actions>
      <router-link to="/repos" class="btn btn-sm btn-ghost">Repositories</router-link>
      <router-link :to="`/repos/${repoId}/games`" class="btn btn-sm btn-ghost">Games</router-link>
      <button v-if="canWrite" class="btn btn-sm btn-primary" @click="openUpload()">
        <Upload :size="16" />
        Upload Server
      </button>
    </template>

    <RepoImportProgress kind="server" :repo-id="repoId" />

    <!-- Repository load failure -->
    <div v-if="repoError" class="alert alert-error text-sm py-2 mb-4">{{ repoError }}</div>

    <template v-else>
      <RepoUploadConnectionStatus
        :key="repoId" :repo-id="repoId" :has-running="repoUploadJobs.some(job => job.status === 'running')"
        @restart="loadRemoteServers"
      />
      <section v-if="repoUploadJobs.length" aria-label="Repository uploads" class="mb-4 space-y-2">
        <h2 class="font-semibold">Repository uploads</h2>
        <div v-for="job in repoUploadJobs" :key="job.id" class="rounded-lg border border-base-300 bg-base-100 p-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="font-medium break-words">{{ job.serverName }}</p>
            <button v-if="job.status !== 'running'" class="btn btn-sm btn-ghost" @click="store.dismissUpload(job.id)">
              Dismiss
            </button>
          </div>
          <p v-if="job.target" class="text-xs break-all">Target: {{ job.target.itemId }} (revision {{ job.target.expectedLatestRevision }})</p>
          <RepoUploadProgress :job="job" />
        </div>
      </section>
      <!-- Remote list error (e.g. repository unreachable) -->
      <div v-if="remoteError" class="alert alert-error text-sm py-2 mb-4">
        <div class="flex flex-wrap items-center justify-between gap-2 w-full">
          <span>{{ remoteError }}</span>
          <button class="btn btn-sm btn-ghost" @click="loadRemoteServers">Retry</button>
        </div>
      </div>

      <div v-if="importError && !showDetails" role="alert" class="alert alert-error text-sm py-2 mb-4">
        {{ importError }}
      </div>
      <div v-if="successMessage" class="alert alert-success text-sm py-2 mb-4">
        {{ successMessage }}
      </div>

      <!-- Write access requires a stored upload token -->
      <div v-if="!canWrite" class="alert alert-info text-sm py-2 mb-4">
        This repository has no upload token configured.
        <router-link :to="`/repos/${repoId}/edit`" class="link link-hover font-medium">
          Edit the repository
        </router-link>
        to upload or remove servers.
      </div>

      <!-- Filters -->
      <div class="flex flex-wrap gap-2 mb-4">
        <input
          v-model="searchInput"
          type="text"
          placeholder="Search servers..."
          class="input input-bordered input-sm w-56"
          @input="onSearchInput"
        />
      </div>

      <!-- Loading -->
      <div v-if="remoteServerLoading && remoteServers.length === 0" class="flex justify-center py-12">
        <span class="loading loading-spinner loading-lg"></span>
      </div>

      <!-- Remote servers grid -->
      <div
        v-else-if="remoteServers.length > 0"
        class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
      >
        <div
          v-for="server in remoteServers"
          :key="server.id"
          class="card bg-base-100 shadow-md flex flex-col"
        >
          <figure class="bg-base-300 h-40 flex items-center justify-center">
            <Server class="w-10 h-10 opacity-20" />
          </figure>

          <div class="card-body p-4 flex flex-col gap-2 flex-1">
            <h3 class="font-semibold text-sm leading-snug line-clamp-2">{{ server.name }}</h3>
            <p class="text-xs opacity-60 truncate">{{ server.gameName || 'No game' }}</p>

            <div class="flex flex-wrap gap-1">
              <span v-if="server.gamedigType" class="badge badge-xs badge-primary">
                {{ server.gamedigType }}
              </span>
              <span v-if="server.status" class="badge badge-xs" :class="statusBadgeClass(server.status)">
                {{ server.status }}
              </span>
            </div>

            <div class="mt-auto flex items-center justify-between gap-2 text-xs opacity-70 pt-2">
              <span>{{ formatBytes(server.size) }}</span>
              <span>{{ formatDate(server.updatedAt) }}</span>
            </div>

            <div class="flex gap-2 mt-2">
              <button class="btn btn-sm btn-ghost flex-1" @click="openDetails(server)">
                Details
              </button>
              <button
                class="btn btn-sm btn-primary flex-1"
                :disabled="importBusyId !== null || imports.isImporting(repoId, 'server', server.id)"
                :aria-label="`Import ${server.name}`"
                :aria-busy="importBusyId === server.id || imports.isImporting(repoId, 'server', server.id)"
                @click="importSelected(server)"
              >
                <span
                  v-if="importBusyId === server.id || imports.isImporting(repoId, 'server', server.id)"
                  class="loading loading-spinner loading-xs"
                ></span>
                Import
              </button>
              <button
                v-if="canWrite"
                class="btn btn-sm btn-ghost btn-square text-error"
                :disabled="store.isRemovingServer(repoId, server.id)"
                aria-label="Remove from repository"
                @click="askRemove(server)"
              >
                <Trash2 :size="16" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Empty state -->
      <div
        v-else-if="!remoteServerLoading && !remoteError"
        class="flex flex-col items-center justify-center py-16"
      >
        <Server class="w-10 h-10 mb-3 opacity-20" />
        <p class="text-sm opacity-50">No servers found in this repository.</p>
      </div>

      <Pagination
        v-if="!remoteError && remoteServerMeta.totalPages > 1"
        :current-page="currentPage"
        :total-pages="remoteServerMeta.totalPages"
        @page-change="handlePageChange"
      />
    </template>
  </PageLayout>

  <!-- Server details modal -->
  <div v-if="showDetails && selectedServer" class="modal modal-open" @click.self="closeDetails">
    <div class="modal-box max-w-3xl">
      <div class="flex items-start justify-between gap-4">
        <h3 class="font-bold text-lg">{{ selectedServer.name }}</h3>
        <button class="btn btn-sm btn-ghost btn-square" aria-label="Close details" @click="closeDetails">
          <X :size="16" />
        </button>
      </div>

      <div v-if="detailsLoading" class="flex justify-center py-8">
        <span class="loading loading-spinner loading-md"></span>
      </div>

      <template v-else>
        <div class="grid grid-cols-2 md:grid-cols-3 gap-3 mt-4 text-sm">
          <div>
            <p class="text-xs opacity-60">Game</p>
            <p class="font-medium">{{ selectedServer.gameName || selectedServer.game_name || '-' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Gamedig Type</p>
            <p class="font-medium">{{ selectedServer.gamedigType || '-' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Status</p>
            <p class="font-medium">{{ selectedServer.status || '-' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Server version</p>
            <p class="font-medium break-words">{{ typeof selectedServer.appVersion === 'string' && selectedServer.appVersion.trim() ? selectedServer.appVersion : 'Unknown' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Install Status</p>
            <p class="font-medium">{{ selectedServer.installStatus || '-' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Query Port</p>
            <p class="font-medium">{{ selectedServer.queryPort ?? '-' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Server Port</p>
            <p class="font-medium">{{ selectedServer.serverPort ?? '-' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Max Players</p>
            <p class="font-medium">{{ selectedServer.maxPlayers ?? '-' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Size</p>
            <p class="font-medium">{{ formatBytes(selectedServer.size) }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Updated</p>
            <p class="font-medium">{{ formatDate(selectedServer.updatedAt) }}</p>
          </div>
          <div class="col-span-2">
            <p class="text-xs opacity-60">Executable</p>
            <p class="font-medium font-mono break-all">{{ selectedServer.executable || '-' }}</p>
          </div>
          <div class="col-span-2">
            <p class="text-xs opacity-60">SHA-256</p>
            <p class="font-mono text-xs break-all">{{ selectedServer.sha256 }}</p>
          </div>
        </div>

        <div v-if="selectedServer.configs && selectedServer.configs.length > 0" class="mt-4">
          <p class="text-xs opacity-60 mb-2">Config Files</p>
          <div class="flex flex-col gap-1">
            <div
              v-for="config in selectedServer.configs"
              :key="config.filename"
              class="flex items-center justify-between gap-3 text-sm border border-base-300 rounded-lg px-3 py-2"
            >
              <span class="min-w-0">
                <span class="block font-medium truncate">{{ config.name }}</span>
                <span class="block text-xs opacity-60 font-mono truncate">{{ config.filename }}</span>
              </span>
              <span class="text-xs opacity-70 flex-shrink-0">
                {{ formatBytes(config.size ?? 0) }}
              </span>
            </div>
          </div>
        </div>
        <RepoRevisionHistory ref="history" :key="`${repoId}:${selectedServer.id}`" :repo-id="repoId"
          kind="server" :item-id="selectedServer.id" :item-name="selectedServer.name" :can-write="canWrite"
          :import-disabled="importBusyId !== null || imports.isImporting(repoId, 'server', selectedServer.id)"
          @import="revision => importSelected(selectedServer!, repoId, revision)"
          @publish="openUpload" @changed="refreshSelectedServer()" />
      </template>

      <div v-if="importError" role="alert" class="alert alert-error text-sm py-2 mt-4">{{ importError }}</div>

      <div class="modal-action">
        <button class="btn btn-ghost btn-sm" @click="closeDetails">Close</button>
        <button
          class="btn btn-primary btn-sm"
          :disabled="detailsLoading || importBusyId !== null || imports.isImporting(repoId, 'server', selectedServer.id)"
          :aria-label="`Import ${selectedServer.name}`"
          :aria-busy="importBusyId === selectedServer.id || imports.isImporting(repoId, 'server', selectedServer.id)"
          @click="importSelected(selectedServer)"
        >
          <span
            v-if="importBusyId === selectedServer.id || imports.isImporting(repoId, 'server', selectedServer.id)"
            class="loading loading-spinner loading-xs"
          ></span>
          Import
        </button>
      </div>
    </div>
  </div>

  <RepoCompatibilityWarning v-if="importWarning" :name="importWarning.item.name" kind="server"
    :compatibility="importWarning.compatibility" @cancel="cancelImport" @confirm="confirmImport" />

  <!-- Upload server modal -->
  <div v-if="showUpload" class="modal modal-open" @click.self="closeUpload">
    <div class="modal-box max-w-xl">
      <div class="flex items-start justify-between gap-4">
        <h3 class="font-bold text-lg">{{ uploadTarget ? 'Publish New Version' : 'Upload Server' }}</h3>
        <button class="btn btn-sm btn-ghost btn-square" aria-label="Close upload" @click="closeUpload">
          <X :size="16" />
        </button>
      </div>
      <p class="text-sm opacity-70 mt-1">
        <template v-if="uploadTarget">Publish a local server to {{ selectedServer?.name }} ({{ uploadTarget.itemId }}), based on revision {{ uploadTarget.expectedLatestRevision }}.</template>
        <template v-else>Choose a server from your local library to upload to this repository.</template>
      </p>

      <input
        v-model="uploadSearch"
        type="text"
        aria-label="Search local servers"
        placeholder="Search local servers..."
        class="input input-bordered input-sm w-full mt-4"
        @input="onUploadSearchInput"
      />

      <div v-if="uploadError" class="alert alert-error text-sm py-2 mt-3">{{ uploadError }}</div>

      <div class="mt-3 max-h-80 overflow-y-auto flex flex-col gap-1 pr-1">
        <div v-if="uploadLoading" class="flex justify-center py-8">
          <span class="loading loading-spinner loading-md"></span>
        </div>

        <template v-else-if="uploadServers.length > 0">
          <button
            v-for="server in uploadServers"
            :key="server.id"
            type="button"
            class="flex items-center gap-3 px-3 py-2 rounded-lg border text-sm text-left transition-colors"
            :class="
              selectedLocalServer?.id === server.id
                ? 'border-primary bg-primary/10'
                : 'border-base-300 hover:bg-base-200'
            "
            :aria-pressed="selectedLocalServer?.id === server.id"
            @click="selectedLocalServer = server"
          >
            <span class="flex-1 min-w-0">
              <span class="block font-medium truncate">{{ server.name }}</span>
              <span class="block text-xs opacity-60">
                {{ server.gameName || 'No game' }}
                <template v-if="server.gamedigType"> · {{ server.gamedigType }}</template>
              </span>
            </span>
            <Check
              v-if="selectedLocalServer?.id === server.id"
              :size="16"
              class="text-primary flex-shrink-0"
            />
          </button>
        </template>

        <p v-else class="text-sm opacity-50 text-center py-6">No local servers found.</p>
      </div>

      <div class="modal-action">
        <button class="btn btn-ghost btn-sm" @click="closeUpload">Cancel</button>
        <button
          class="btn btn-primary btn-sm"
          :disabled="
            !selectedLocalServer ||
            store.isUploadingServer(repoId, String(selectedLocalServer?.id ?? ''))
          "
          @click="confirmUpload"
        >
          <span
            v-if="selectedLocalServer && store.isUploadingServer(repoId, String(selectedLocalServer.id))"
            class="loading loading-spinner loading-xs"
          ></span>
          {{ uploadTarget ? 'Publish version' : 'Upload' }}
        </button>
      </div>
    </div>
  </div>

  <!-- Remove server confirmation modal -->
  <div v-if="showRemove && removingServer" class="modal modal-open" @click.self="closeRemove">
    <div class="modal-box max-w-md">
      <h3 class="font-bold text-lg">Remove Server</h3>
      <p class="text-sm opacity-80 mt-2">
        Remove <span class="font-medium">{{ removingServer.name }}</span> from this repository?
        Its archive and config files will be deleted from the repository and cannot be recovered.
      </p>

      <div v-if="removeError" class="alert alert-error text-sm py-2 mt-3">{{ removeError }}</div>

      <div class="modal-action">
        <button class="btn btn-ghost btn-sm" @click="closeRemove">Cancel</button>
        <button
          class="btn btn-error btn-sm"
          :disabled="store.isRemovingServer(repoId, removingServer.id)"
          @click="confirmRemove"
        >
          <span
            v-if="store.isRemovingServer(repoId, removingServer.id)"
            class="loading loading-spinner loading-xs"
          ></span>
          Remove
        </button>
      </div>
    </div>
  </div>
</template>
