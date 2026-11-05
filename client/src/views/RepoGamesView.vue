<script setup lang="ts">
import { onMounted, onUnmounted, ref, computed, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { storeToRefs } from 'pinia';
import { HardDriveDownload, X } from 'lucide-vue-next';
import { useReposStore } from '../stores/repos';
import { useAuthStore } from '../stores/auth';
import type { RemoteGameSummary } from '../api/repos';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';
import { formatBytes, formatDate } from '../utils/format';

const router = useRouter();
const route = useRoute();
const store = useReposStore();
const auth = useAuthStore();

const { current: repo, remoteGames, remoteMeta, remoteLoading, healthMap, importingIds } =
  storeToRefs(store);

const repoId = computed(() => Number(route.params.id));
const health = computed(() =>
  Number.isFinite(repoId.value) ? healthMap.value[repoId.value] : undefined,
);

const repoLoading = ref(false);
const repoError = ref('');
const remoteError = ref('');
const importError = ref('');
const currentPage = ref(1);
const searchInput = ref('');

// Details modal state
const showDetails = ref(false);
const detailsLoading = ref(false);
const selectedGame = ref<RemoteGameSummary | null>(null);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

async function loadRemoteGames() {
  remoteError.value = '';
  try {
    await store.fetchRemoteGames(repoId.value, { page: currentPage.value });
  } catch (e: any) {
    remoteError.value = e?.response?.data?.message || 'Failed to load games from this repository.';
  }
}

async function loadRepo() {
  repoLoading.value = true;
  repoError.value = '';
  store.clearRemoteGames();
  try {
    const loaded = await store.fetchRepo(repoId.value);
    if (!loaded) {
      repoError.value = 'Repository not found.';
      return;
    }
    if (!healthMap.value[repoId.value]) void store.fetchHealth(repoId.value);
    await loadRemoteGames();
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
    store.setRemoteSearch(searchInput.value.trim());
    loadRemoteGames();
  }, 300);
}

function handlePageChange(page: number) {
  currentPage.value = page;
  loadRemoteGames();
}

function imageFor(game: RemoteGameSummary): string | null {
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
    if (detail) selectedGame.value = detail;
  } finally {
    detailsLoading.value = false;
  }
}

function closeDetails() {
  showDetails.value = false;
  selectedGame.value = null;
}

async function importSelected(game: RemoteGameSummary) {
  importError.value = '';
  try {
    const imported = await store.importGame(repoId.value, game.id);
    showDetails.value = false;
    router.push(`/games/${imported.id}`);
  } catch (e: any) {
    importError.value = e?.response?.data?.message || 'Failed to import game.';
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
    closeDetails();
    await loadRepo();
  },
);

onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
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
    </template>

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

      <div v-if="importError" class="alert alert-error text-sm py-2 mb-4">{{ importError }}</div>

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
      <div v-if="remoteLoading && remoteGames.length === 0" class="flex justify-center py-12">
        <span class="loading loading-spinner loading-lg"></span>
      </div>

      <!-- Remote games grid -->
      <div
        v-else-if="remoteGames.length > 0"
        class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
      >
        <div v-for="game in remoteGames" :key="game.id" class="card bg-base-100 shadow-md flex flex-col">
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
                :disabled="importingIds.includes(game.id)"
                @click="importSelected(game)"
              >
                <span v-if="importingIds.includes(game.id)" class="loading loading-spinner loading-xs"></span>
                Import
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

      <div class="modal-action">
        <button class="btn btn-ghost btn-sm" @click="closeDetails">Close</button>
        <button
          class="btn btn-primary btn-sm"
          :disabled="importingIds.includes(selectedGame.id)"
          @click="importSelected(selectedGame)"
        >
          <span v-if="importingIds.includes(selectedGame.id)" class="loading loading-spinner loading-xs"></span>
          Import
        </button>
      </div>
    </div>
  </div>
</template>
