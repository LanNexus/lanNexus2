<script setup lang="ts">
import { onMounted, onUnmounted, ref, computed, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { storeToRefs } from 'pinia';
import { Check, HardDriveDownload, Trash2, Upload, X } from 'lucide-vue-next';
import { useReposStore } from '../stores/repos';
import { useRepoImportsStore } from '../stores/repo-imports';
import { useAuthStore } from '../stores/auth';
import { listGames } from '../api/games';
import type { Game } from '../api/games';
import type { RemoteGameSummary, RepoUploadJob } from '../api/repos';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';
import RepoImportProgress from '../components/RepoImportProgress.vue';
import { formatBytes, formatDate } from '../utils/format';

const router = useRouter();
const route = useRoute();
const store = useReposStore();
const imports = useRepoImportsStore();
const auth = useAuthStore();

const { current: repo, remoteGames, remoteMeta, remoteLoading, healthMap } =
  storeToRefs(store);

const repoId = computed(() => Number(route.params.id));
const health = computed(() =>
  Number.isFinite(repoId.value) ? healthMap.value[repoId.value] : undefined,
);

const repoLoading = ref(false);
const repoError = ref('');
const remoteError = ref('');
const importError = ref('');
const successMessage = ref('');
const currentPage = ref(1);
const searchInput = ref('');
const uploadRestartNotice = ref(false);
let remoteLoadRequest = 0;

const repoUploadJobs = computed(() => store.uploadJobs
  .filter((job) => job.repoId === repoId.value && !store.dismissedUploadIds.includes(job.id))
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt) ||
    Number(b.status === 'running') - Number(a.status === 'running') ||
    b.updatedAt.localeCompare(a.updatedAt)));

// One representation per game: an active/failed upload takes the place of its
// existing remote card. Successful uploads use normal cards after reconciliation.
const visibleUploadJobs = computed(() => {
  const seen = new Set<string>();
  return repoUploadJobs.value.filter((job) => {
    if (seen.has(job.gameId)) return false;
    seen.add(job.gameId);
    if (job.status === 'succeeded') {
      return !remoteGames.value.some((game) => game.id === job.gameId);
    }
    return true;
  });
});
const visibleRemoteGames = computed(() => remoteGames.value.filter(
  (game) => !visibleUploadJobs.value.some((job) => job.gameId === game.id),
));

function uploadStatus(job: RepoUploadJob): string {
  if (job.status === 'succeeded') return 'Uploaded';
  if (job.status === 'failed') return job.error?.outcomeUnknown ? 'Upload outcome uncertain' : 'Upload failed';
  if (job.phase === 'preparing') return 'Preparing archive';
  if (job.phase === 'finalizing') return 'Finalizing upload';
  return 'Uploading';
}

function uploadImage(job: RepoUploadJob): string | null {
  const game = remoteGames.value.find((item) => item.id === job.gameId) ||
    uploadGames.value.find((item) => item.id === job.gameId);
  return game ? imageFor(game) : null;
}

// Write access is gated on the repo having a stored upload token.
const canWrite = computed(() => Boolean(repo.value?.hasAuthToken));

// Details modal state
const showDetails = ref(false);
const detailsLoading = ref(false);
const selectedGame = ref<RemoteGameSummary | null>(null);

// Upload modal state. Local games are fetched directly from the API (not the
// global games store) so this search never leaks into the Games page.
const showUpload = ref(false);
const uploadSearch = ref('');
const uploadGames = ref<Game[]>([]);
const uploadLoading = ref(false);
const selectedLocalGame = ref<Game | null>(null);
const uploadError = ref('');

// Remove confirmation state
const showRemove = ref(false);
const removingGame = ref<RemoteGameSummary | null>(null);
const removeError = ref('');

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let uploadDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let uploadRequestId = 0;

async function loadRemoteGames() {
  const request = ++remoteLoadRequest;
  const id = repoId.value;
  remoteError.value = '';
  try {
    await store.fetchRemoteGames(id, { page: currentPage.value });
  } catch (e: any) {
    if (request !== remoteLoadRequest || id !== repoId.value) return;
    remoteError.value = e?.response?.data?.message || 'Failed to load games from this repository.';
  }
}

async function loadRepo() {
  const id = repoId.value;
  repoLoading.value = true;
  repoError.value = '';
  store.clearRemoteGames();
  void store.fetchUploadJobs(id);
  try {
    const loaded = await store.fetchRepo(id);
    if (id !== repoId.value) return;
    if (!loaded) {
      repoError.value = 'Repository not found.';
      return;
    }
    if (!healthMap.value[repoId.value]) void store.fetchHealth(repoId.value);
    await loadRemoteGames();
  } catch (e: any) {
    repoError.value = e?.response?.data?.message || 'Failed to load repository.';
  } finally {
    if (id === repoId.value) repoLoading.value = false;
  }
}

function onSearchInput() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    currentPage.value = 1;
    successMessage.value = '';
    store.setRemoteSearch(searchInput.value.trim());
    loadRemoteGames();
  }, 300);
}

function handlePageChange(page: number) {
  currentPage.value = page;
  successMessage.value = '';
  loadRemoteGames();
}

function imageFor(game: Pick<RemoteGameSummary, 'imageCard' | 'headerImage' | 'logo' | 'icon'>): string | null {
  return game.imageCard || game.headerImage || game.logo || game.icon || null;
}

function statusBadgeClass(status: string): string {
  const normalized = status.toLowerCase();
  if (['published', 'live', 'active'].includes(normalized)) return 'badge-success';
  if (['draft', 'pending', 'unpublished'].includes(normalized)) return 'badge-ghost';
  if (['archived', 'disabled', 'inactive'].includes(normalized)) return 'badge-warning';
  return 'badge-ghost';
}

async function openDetails(game: RemoteGameSummary) {
  selectedGame.value = game;
  showDetails.value = true;
  detailsLoading.value = true;
  try {
    const detail = await store.fetchRemoteGame(repoId.value, game.id);
    if (detail) selectedGame.value = { ...detail, size: detail.size || game.size };
  } finally {
    detailsLoading.value = false;
  }
}

function closeDetails() {
  showDetails.value = false;
  selectedGame.value = null;
}

async function importSelected(game: RemoteGameSummary) {
  const id = repoId.value;
  importError.value = '';
  try {
    if (await imports.start(id, 'game', game)) {
      if (id === repoId.value && selectedGame.value?.id === game.id) closeDetails();
    }
  } catch (e: any) {
    if (id !== repoId.value) return;
    importError.value = e?.response?.data?.message || 'Could not confirm the import started. Check import status before retrying.';
  }
}

// ── Upload flow ───────────────────────────────────────────────────────────

async function loadLocalGames() {
  // Ignore responses from superseded requests (rapid typing in the search box).
  const requestId = ++uploadRequestId;
  uploadLoading.value = true;
  try {
    const result = await listGames({
      search: uploadSearch.value.trim() || undefined,
      page: 1,
      perPage: 100,
    });
    if (requestId !== uploadRequestId) return;
    uploadGames.value = result.items;
  } catch {
    if (requestId === uploadRequestId) uploadGames.value = [];
  } finally {
    if (requestId === uploadRequestId) uploadLoading.value = false;
  }
}

function onUploadSearchInput() {
  if (uploadDebounceTimer) clearTimeout(uploadDebounceTimer);
  uploadDebounceTimer = setTimeout(() => {
    void loadLocalGames();
  }, 300);
}

function openUpload() {
  uploadSearch.value = '';
  uploadError.value = '';
  selectedLocalGame.value = null;
  uploadGames.value = [];
  showUpload.value = true;
  void loadLocalGames();
}

function closeUpload() {
  showUpload.value = false;
  selectedLocalGame.value = null;
  uploadError.value = '';
  uploadSearch.value = '';
  // Invalidate any in-flight search response so it cannot repopulate the list
  // after the modal closes.
  uploadRequestId += 1;
  if (uploadDebounceTimer) clearTimeout(uploadDebounceTimer);
}

async function confirmUpload() {
  const game = selectedLocalGame.value;
  if (!game || store.isUploading(repoId.value, game.id)) return;
  const id = repoId.value;
  uploadError.value = '';
  try {
    await store.uploadGameToRepo(id, game.id);
    if (id !== repoId.value || auth.user?.role !== 'admin') return;
    closeUpload();
  } catch (e: any) {
    if (id !== repoId.value || auth.user?.role !== 'admin') return;
    uploadError.value =
      e?.response?.data?.message ||
      'Could not confirm the upload was accepted. Check upload status and the repository before trying again.';
  }
}

watch(
  () => repoUploadJobs.value.filter((job) => job.status === 'succeeded')
    .map((job) => `${job.id}:${job.revision}`).sort().join(','),
  (completed, previous) => {
    if (completed && completed !== previous && auth.user?.role === 'admin') {
      void loadRemoteGames();
    }
  },
);

watch(() => store.uploadInstanceId, (instance, previous) => {
  if (instance && previous && instance !== previous) {
    uploadRestartNotice.value = true;
    void loadRemoteGames();
  }
});

watch(() => auth.user?.role, (role) => {
  if (role === 'admin') return;
  closeUpload();
  uploadGames.value = [];
  uploadRestartNotice.value = false;
});

// ── Remove flow ───────────────────────────────────────────────────────────

function askRemove(game: RemoteGameSummary) {
  removingGame.value = game;
  removeError.value = '';
  showRemove.value = true;
}

function closeRemove() {
  showRemove.value = false;
  removingGame.value = null;
  removeError.value = '';
}

async function confirmRemove() {
  const game = removingGame.value;
  if (!game) return;
  removeError.value = '';
  try {
    await store.removeGameFromRepo(repoId.value, game.id);
    closeRemove();
    successMessage.value = `"${game.name}" was removed from the repository.`;
    // Removing the only game on a page would leave the user on an empty page.
    if (remoteGames.value.length === 1 && currentPage.value > 1) {
      currentPage.value -= 1;
    }
    await loadRemoteGames();
  } catch (e: any) {
    removeError.value =
      e?.response?.data?.message || 'Failed to remove game from the repository.';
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

// Route reuse: navigating between two repo game lists does not remount this view.
watch(
  () => route.params.id,
  async (newId, oldId) => {
    if (newId === oldId) return;
    if (!Number.isFinite(repoId.value) || repoId.value <= 0) return;
    currentPage.value = 1;
    searchInput.value = '';
    store.setRemoteSearch('');
    importError.value = '';
    successMessage.value = '';
    uploadRestartNotice.value = false;
    closeDetails();
    closeUpload();
    closeRemove();
    await loadRepo();
  },
);

onUnmounted(() => {
  remoteLoadRequest++;
  if (debounceTimer) clearTimeout(debounceTimer);
  if (uploadDebounceTimer) clearTimeout(uploadDebounceTimer);
});
</script>

<template>
  <PageLayout :loading="repoLoading">
    <template #title>{{ repo?.name || 'Repository Games' }}</template>
    <template #subtitle>
      <div class="flex flex-wrap items-center gap-2">
        <span v-if="repo" class="font-mono">{{ repo.baseUrl }}</span>
        <span v-else>Browse and import games from a remote lanNexus2 repository</span>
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
      <router-link :to="`/repos/${repoId}/servers`" class="btn btn-sm btn-ghost">Servers</router-link>
      <button v-if="canWrite" class="btn btn-sm btn-primary" @click="openUpload">
        <Upload :size="16" />
        Upload Game
      </button>
    </template>

    <RepoImportProgress kind="game" :repo-id="repoId" />

    <!-- Repository load failure -->
    <div v-if="repoError" class="alert alert-error text-sm py-2 mb-4">{{ repoError }}</div>

    <template v-else>
      <!-- Remote list error (e.g. repository unreachable) -->
      <div v-if="remoteError" class="alert alert-error text-sm py-2 mb-4">
        <div class="flex flex-wrap items-center justify-between gap-2 w-full">
          <span>{{ remoteError }}</span>
          <button class="btn btn-sm btn-ghost" @click="loadRemoteGames">Retry</button>
        </div>
      </div>

      <div v-if="importError && !showDetails" class="alert alert-error text-sm py-2 mb-4">
        {{ importError }}
      </div>
      <div v-if="successMessage" class="alert alert-success text-sm py-2 mb-4">
        {{ successMessage }}
      </div>

      <div v-if="uploadRestartNotice" class="alert alert-warning text-sm py-2 mb-4" role="status">
        Upload history was reset after an API restart. Check this repository before retrying an upload.
      </div>
      <div v-if="store.uploadSyncErrors[repoId]" class="alert alert-warning text-sm py-2 mb-4" role="status">
        <span>{{ store.uploadSyncErrors[repoId] }}</span>
        <button class="btn btn-sm btn-ghost" @click="store.fetchUploadJobs(repoId)">Refresh status</button>
      </div>
      <p v-if="!store.uploadConnected && repoUploadJobs.some((job) => job.status === 'running')" class="text-sm opacity-70 mb-4" role="status">
        Live upload updates disconnected. Status will refresh when the connection returns.
      </p>

      <!-- Write access requires a stored upload token -->
      <div v-if="!canWrite" class="alert alert-info text-sm py-2 mb-4">
        This repository has no upload token configured.
        <router-link :to="`/repos/${repoId}/edit`" class="link link-hover font-medium">
          Edit the repository
        </router-link>
        to upload or remove games.
      </div>

      <!-- Filters -->
      <div class="flex flex-wrap gap-2 mb-4">
        <input
          v-model="searchInput"
          type="text"
          placeholder="Search games..."
          class="input input-bordered input-sm w-56"
          @input="onSearchInput"
        />
      </div>

      <!-- Loading -->
      <div v-if="remoteLoading && remoteGames.length === 0 && visibleUploadJobs.length === 0" class="flex justify-center py-12">
        <span class="loading loading-spinner loading-lg"></span>
      </div>

      <!-- Remote games grid -->
      <div
        v-else-if="remoteGames.length > 0 || visibleUploadJobs.length > 0"
        class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
      >
        <div v-for="job in visibleUploadJobs" :key="`upload:${job.id}`" class="card bg-base-100 shadow-md flex flex-col">
          <figure class="bg-base-300 h-40 overflow-hidden flex items-center justify-center">
            <img v-if="uploadImage(job)" :src="uploadImage(job)!" :alt="job.gameName" class="w-full h-full object-cover" />
            <Upload v-else class="w-10 h-10 opacity-20" aria-hidden="true" />
          </figure>
          <div class="card-body p-4 flex flex-col gap-2 flex-1">
            <h3 class="font-semibold text-sm leading-snug line-clamp-2">{{ job.gameName }}</h3>
            <p class="text-sm flex items-center gap-2" role="status" aria-live="polite">
              <span v-if="job.status === 'running'" class="loading loading-spinner loading-xs" aria-hidden="true"></span>
              <span :class="{ 'text-error': job.status === 'failed' }">{{ uploadStatus(job) }}</span>
            </p>
            <p v-if="job.status === 'running'" class="text-xs opacity-70">
              You can leave this page. The upload continues in the background.
            </p>
            <p v-if="job.error" class="text-sm break-words">{{ job.error.message }}</p>
            <p v-if="job.error?.outcomeUnknown" class="text-xs opacity-70">
              Check the repository before uploading again.
            </p>
            <p v-if="job.status === 'succeeded'" class="text-xs opacity-70">
              Upload completed. The game is not in the current page or search results.
            </p>
            <div v-if="job.status !== 'running'" class="mt-auto pt-2 flex justify-end">
              <button class="btn btn-sm btn-ghost" @click="store.dismissUpload(job.id)">Dismiss</button>
              <button v-if="job.status === 'succeeded'" class="btn btn-sm btn-ghost" @click="loadRemoteGames">Refresh list</button>
            </div>
          </div>
        </div>
        <div v-for="game in visibleRemoteGames" :key="game.id" class="card bg-base-100 shadow-md flex flex-col">
          <figure v-if="imageFor(game)" class="bg-base-300 h-40 overflow-hidden">
            <img :src="imageFor(game)!" :alt="game.name" class="w-full h-full object-cover" />
          </figure>
          <figure v-else class="bg-base-300 h-40 flex items-center justify-center">
            <HardDriveDownload class="w-10 h-10 opacity-20" />
          </figure>

          <div class="card-body p-4 flex flex-col gap-2 flex-1">
            <h3 class="font-semibold text-sm leading-snug line-clamp-2">{{ game.name }}</h3>

            <div class="flex flex-wrap gap-1">
              <span class="badge badge-xs badge-primary">{{ game.type || 'Other' }}</span>
              <span class="badge badge-xs" :class="statusBadgeClass(game.status)">
                {{ game.status || 'Unknown' }}
              </span>
              <span v-if="game.needsKey" class="badge badge-xs badge-warning">Key Required</span>
            </div>

            <div class="mt-auto flex items-center justify-between gap-2 text-xs opacity-70 pt-2">
              <span>{{ formatBytes(game.size) }}</span>
              <span>{{ formatDate(game.updatedAt) }}</span>
            </div>

            <div class="flex gap-2 mt-2">
              <button class="btn btn-sm btn-ghost flex-1" @click="openDetails(game)">Details</button>
              <button
                class="btn btn-sm btn-primary flex-1"
                :disabled="imports.isImporting(repoId, 'game', game.id)"
                @click="importSelected(game)"
              >
                <span v-if="imports.isImporting(repoId, 'game', game.id)" class="loading loading-spinner loading-xs"></span>
                Import
              </button>
              <button
                v-if="canWrite"
                class="btn btn-sm btn-ghost btn-square text-error"
                :disabled="store.isRemoving(repoId, game.id)"
                aria-label="Remove from repository"
                @click="askRemove(game)"
              >
                <Trash2 :size="16" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Empty state -->
      <div
        v-else-if="!remoteLoading && !remoteError"
        class="flex flex-col items-center justify-center py-16"
      >
        <HardDriveDownload class="w-10 h-10 mb-3 opacity-20" />
        <p class="text-sm opacity-50">No games found in this repository.</p>
      </div>

      <Pagination
        v-if="!remoteError && remoteMeta.totalPages > 1"
        :current-page="currentPage"
        :total-pages="remoteMeta.totalPages"
        @page-change="handlePageChange"
      />
    </template>
  </PageLayout>

  <!-- Game details modal -->
  <div v-if="showDetails && selectedGame" class="modal modal-open" @click.self="closeDetails">
    <div class="modal-box max-w-3xl">
      <div class="flex items-start justify-between gap-4">
        <h3 class="font-bold text-lg">{{ selectedGame.name }}</h3>
        <button class="btn btn-sm btn-ghost btn-square" aria-label="Close details" @click="closeDetails">
          <X :size="16" />
        </button>
      </div>

      <div v-if="detailsLoading" class="flex justify-center py-8">
        <span class="loading loading-spinner loading-md"></span>
      </div>

      <template v-else>
        <figure v-if="imageFor(selectedGame)" class="rounded-xl overflow-hidden bg-base-300 mt-3">
          <img
            :src="imageFor(selectedGame)!"
            :alt="selectedGame.name"
            class="w-full h-56 object-cover"
          />
        </figure>

        <p v-if="selectedGame.description" class="text-sm opacity-80 mt-3">
          {{ selectedGame.description }}
        </p>

        <div class="grid grid-cols-2 md:grid-cols-3 gap-3 mt-4 text-sm">
          <div>
            <p class="text-xs opacity-60">Type</p>
            <p class="font-medium">{{ selectedGame.type || 'Other' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Status</p>
            <p class="font-medium">{{ selectedGame.status || 'Unknown' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Size</p>
            <p class="font-medium">{{ formatBytes(selectedGame.size) }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Updated</p>
            <p class="font-medium">{{ formatDate(selectedGame.updatedAt) }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Needs Key</p>
            <p class="font-medium">{{ selectedGame.needsKey ? 'Yes' : 'No' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Steam App ID</p>
            <p class="font-medium">{{ selectedGame.steamAppId || '-' }}</p>
          </div>
          <div v-if="selectedGame.executable || selectedGame.executables.length > 0" class="col-span-2">
            <p class="text-xs opacity-60">Executable</p>
            <p class="font-medium font-mono break-all">
              {{ selectedGame.executable || selectedGame.executables.join(', ') }}
            </p>
          </div>
          <div>
            <p class="text-xs opacity-60">SHA-256</p>
            <p class="font-mono text-xs break-all">{{ selectedGame.sha256 }}</p>
          </div>
        </div>
      </template>

      <div v-if="importError" class="alert alert-error text-sm py-2 mt-4">{{ importError }}</div>

      <div class="modal-action">
        <button class="btn btn-ghost btn-sm" @click="closeDetails">Close</button>
        <button
          class="btn btn-primary btn-sm"
          :disabled="detailsLoading || imports.isImporting(repoId, 'game', selectedGame.id)"
          @click="importSelected(selectedGame)"
        >
          <span v-if="imports.isImporting(repoId, 'game', selectedGame.id)" class="loading loading-spinner loading-xs"></span>
          Import
        </button>
      </div>
    </div>
  </div>

  <!-- Upload game modal -->
  <div v-if="showUpload" class="modal modal-open" @click.self="closeUpload">
    <div class="modal-box max-w-xl">
      <div class="flex items-start justify-between gap-4">
        <h3 class="font-bold text-lg">Upload Game</h3>
        <button class="btn btn-sm btn-ghost btn-square" aria-label="Close upload" @click="closeUpload">
          <X :size="16" />
        </button>
      </div>
      <p class="text-sm opacity-70 mt-1">
        Choose a game from your local library to upload to this repository.
      </p>

      <input
        v-model="uploadSearch"
        type="text"
        placeholder="Search local games..."
        class="input input-bordered input-sm w-full mt-4"
        @input="onUploadSearchInput"
      />

      <div v-if="uploadError" class="alert alert-error text-sm py-2 mt-3">{{ uploadError }}</div>

      <div class="mt-3 max-h-80 overflow-y-auto flex flex-col gap-1 pr-1">
        <div v-if="uploadLoading" class="flex justify-center py-8">
          <span class="loading loading-spinner loading-md"></span>
        </div>

        <template v-else-if="uploadGames.length > 0">
          <button
            v-for="game in uploadGames"
            :key="game.id"
            type="button"
            class="flex items-center gap-3 px-3 py-2 rounded-lg border text-sm text-left transition-colors"
            :class="
              selectedLocalGame?.id === game.id
                ? 'border-primary bg-primary/10'
                : 'border-base-300 hover:bg-base-200'
            "
            :disabled="store.isUploading(repoId, game.id)"
            @click="selectedLocalGame = game"
          >
            <span class="flex-1 min-w-0">
              <span class="block font-medium truncate">{{ game.name }}</span>
              <span class="block text-xs opacity-60">
                {{ store.isUploading(repoId, game.id) ? 'Upload in progress' : `${game.type || 'Other'} · ${game.status || 'Unknown'}` }}
              </span>
            </span>
            <Check
              v-if="selectedLocalGame?.id === game.id"
              :size="16"
              class="text-primary flex-shrink-0"
            />
          </button>
        </template>

        <p v-else class="text-sm opacity-50 text-center py-6">No local games found.</p>
      </div>

      <div class="modal-action">
        <button class="btn btn-ghost btn-sm" @click="closeUpload">Cancel</button>
        <button
          class="btn btn-primary btn-sm"
          :disabled="!selectedLocalGame || store.isUploading(repoId, selectedLocalGame?.id || '')"
          @click="confirmUpload"
        >
          <span
            v-if="selectedLocalGame && store.isUploading(repoId, selectedLocalGame.id)"
            class="loading loading-spinner loading-xs"
          ></span>
          Upload
        </button>
      </div>
    </div>
  </div>

  <!-- Remove game confirmation modal -->
  <div v-if="showRemove && removingGame" class="modal modal-open" @click.self="closeRemove">
    <div class="modal-box max-w-md">
      <h3 class="font-bold text-lg">Remove Game</h3>
      <p class="text-sm opacity-80 mt-2">
        Remove <span class="font-medium">{{ removingGame.name }}</span> from this repository?
        Its archive and images will be deleted from the repository and cannot be recovered.
      </p>

      <div v-if="removeError" class="alert alert-error text-sm py-2 mt-3">{{ removeError }}</div>

      <div class="modal-action">
        <button class="btn btn-ghost btn-sm" @click="closeRemove">Cancel</button>
        <button
          class="btn btn-error btn-sm"
          :disabled="store.isRemoving(repoId, removingGame.id)"
          @click="confirmRemove"
        >
          <span
            v-if="store.isRemoving(repoId, removingGame.id)"
            class="loading loading-spinner loading-xs"
          ></span>
          Remove
        </button>
      </div>
    </div>
  </div>
</template>
