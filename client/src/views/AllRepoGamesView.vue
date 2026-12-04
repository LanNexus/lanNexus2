<script setup lang="ts">
import { onMounted, onUnmounted, ref, computed } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { HardDriveDownload, X } from 'lucide-vue-next';
import { useReposStore } from '../stores/repos';
import { useRepoImportsStore } from '../stores/repo-imports';
import { useAuthStore } from '../stores/auth';
import type { AggregatedRemoteGame } from '../api/repos';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';
import RepoImportProgress from '../components/RepoImportProgress.vue';
import RepoCompatibilityWarning from '../components/RepoCompatibilityWarning.vue';
import { useRepoImportCompatibility } from '../composables/useRepoImportCompatibility';
import { formatBytes, formatDate } from '../utils/format';

const router = useRouter();
const store = useReposStore();
const imports = useRepoImportsStore();
const auth = useAuthStore();

const { allRemoteGames, allRemoteMeta, allRemoteLoading, repoStatuses, allRemoteTruncated } =
  storeToRefs(store);

const reachableCount = computed(() => repoStatuses.value.filter((s) => s.ok).length);
const failedRepos = computed(() => repoStatuses.value.filter((s) => !s.ok));
const isAllowed = computed(() => auth.user?.role === 'admin');
const gameWord = computed(() => (allRemoteMeta.value.total === 1 ? 'game' : 'games'));
const repoWord = computed(() => (repoStatuses.value.length === 1 ? 'repository' : 'repositories'));

const loadError = ref('');
const currentPage = ref(1);
const searchInput = ref('');

// Details modal state
const showDetails = ref(false);
const detailsLoading = ref(false);
const selectedGame = ref<AggregatedRemoteGame | null>(null);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

async function loadGames() {
  loadError.value = '';
  importError.value = '';
  try {
    await store.fetchAllRemoteGames({ page: currentPage.value, perPage: 50 });
  } catch (e: any) {
    loadError.value = e?.response?.data?.message || 'Failed to load games from repositories.';
  }
}

function onSearchInput() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    currentPage.value = 1;
    store.setAllRemoteSearch(searchInput.value.trim());
    loadGames();
  }, 300);
}

function handlePageChange(page: number) {
  currentPage.value = page;
  loadGames();
}

function imageFor(game: AggregatedRemoteGame): string | null {
  return game.imageCard || game.headerImage || game.logo || game.icon || null;
}

function statusBadgeClass(status: string): string {
  const normalized = status.toLowerCase();
  if (['published', 'live', 'active'].includes(normalized)) return 'badge-success';
  if (['draft', 'pending', 'unpublished'].includes(normalized)) return 'badge-ghost';
  if (['archived', 'disabled', 'inactive'].includes(normalized)) return 'badge-warning';
  return 'badge-ghost';
}

async function openDetails(game: AggregatedRemoteGame) {
  selectedGame.value = game;
  showDetails.value = true;
  detailsLoading.value = true;
  try {
    const detail = await store.fetchRemoteGame(game.repoId, game.id);
    // The detail endpoint does not echo provenance; merge it back for the modal.
    if (detail) {
      selectedGame.value = { ...detail, size: detail.size || game.size, repoId: game.repoId, repoName: game.repoName };
    }
  } finally {
    detailsLoading.value = false;
  }
}

function closeDetails() {
  cancelImport();
  showDetails.value = false;
  selectedGame.value = null;
}

const { pending: importWarning, busyId: importBusyId, error: importError,
  check: checkImport, confirm: confirmImport, cancel: cancelImport } = useRepoImportCompatibility<AggregatedRemoteGame>(
  ref(0), () => 'all-repositories', () => `${auth.user?.id ?? ''}:${auth.user?.role ?? ''}`, 'game',
  (id, game) => imports.start(id, 'game', game),
  (game) => { if (selectedGame.value?.repoId === game.repoId && selectedGame.value.id === game.id) closeDetails(); },
);

function importSelected(game: AggregatedRemoteGame) {
  return checkImport(game, game.repoId);
}

// Start every visit with a clean filter so the search box and the results agree.
store.setAllRemoteSearch('');
searchInput.value = '';

onMounted(() => {
  if (!isAllowed.value) {
    router.replace('/');
    return;
  }
  loadGames();
});

onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
});
</script>

<template>
  <PageLayout>
    <template #title>Import from Repository</template>
    <template #subtitle>
      <span v-if="repoStatuses.length > 0">
        Showing {{ allRemoteMeta.total }} {{ gameWord }} from {{ reachableCount }} of
        {{ repoStatuses.length }} {{ repoWord }}
      </span>
      <span v-else>Browse and import games from all registered repositories</span>
    </template>

    <RepoImportProgress kind="game" />

    <template #actions>
      <router-link to="/repos" class="btn btn-sm btn-ghost">Repositories</router-link>
    </template>

    <!-- Load failure -->
    <div v-if="loadError" class="alert alert-error text-sm py-2 mb-4">{{ loadError }}</div>

    <!-- Some repositories could not be reached -->
    <div v-if="failedRepos.length > 0" class="alert alert-warning text-sm py-2 mb-4">
      <div class="flex flex-wrap items-center justify-between gap-2 w-full">
        <span>
          Could not load games from {{ failedRepos.length }}
          {{ failedRepos.length === 1 ? 'repository' : 'repositories' }}:
          {{ failedRepos.map((r) => r.name).join(', ') }}
        </span>
        <button class="btn btn-sm btn-ghost" @click="loadGames">Retry</button>
      </div>
    </div>

    <!-- Result set was truncated by a cap, page limit, or the deadline -->
    <div v-if="allRemoteTruncated" class="alert alert-warning text-sm py-2 mb-4">
      Results were truncated before every repository could be searched. Use a narrower search to
      see more results.
    </div>

    <div v-if="importError && !showDetails" class="alert alert-error text-sm py-2 mb-4">
      {{ importError }}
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

    <!-- Remote games grid -->
    <div v-if="allRemoteLoading && allRemoteGames.length === 0" class="flex justify-center py-12">
      <span class="loading loading-spinner loading-lg" role="status" aria-label="Loading repository games"></span>
    </div>
    <div
      v-else-if="allRemoteGames.length > 0"
      class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4"
    >
      <div
        v-for="game in allRemoteGames"
        :key="game.repoId + ':' + game.id"
        class="card bg-base-100 shadow-md flex flex-col"
      >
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

          <p class="text-xs opacity-60">from {{ game.repoName }}</p>

          <div class="mt-auto flex items-center justify-between gap-2 text-xs opacity-70 pt-2">
            <span>{{ formatBytes(game.size) }}</span>
            <span>{{ formatDate(game.updatedAt) }}</span>
          </div>

          <div class="flex gap-2 mt-2">
            <button class="btn btn-sm btn-ghost flex-1" @click="openDetails(game)">Details</button>
            <button
              class="btn btn-sm btn-primary flex-1"
              :disabled="importBusyId !== null || imports.isImporting(game.repoId, 'game', game.id)"
              @click="importSelected(game)"
            >
              <span
                v-if="imports.isImporting(game.repoId, 'game', game.id)"
                class="loading loading-spinner loading-xs"
              ></span>
              Import
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Empty state -->
    <div
      v-else-if="!allRemoteLoading && !loadError"
      class="flex flex-col items-center justify-center py-16"
    >
      <template v-if="repoStatuses.length === 0">
        <HardDriveDownload class="w-10 h-10 mb-3 opacity-20" />
        <p class="text-sm opacity-50 mb-4">No repositories registered.</p>
        <router-link to="/repos" class="btn btn-sm btn-primary">Add Repository</router-link>
      </template>
      <template v-else>
        <HardDriveDownload class="w-10 h-10 mb-3 opacity-20" />
        <p class="text-sm opacity-50">No games found across your repositories.</p>
      </template>
    </div>

    <Pagination
      v-if="!loadError && allRemoteMeta.totalPages > 1"
      :current-page="currentPage"
      :total-pages="allRemoteMeta.totalPages"
      @page-change="handlePageChange"
    />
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
            <p class="text-xs opacity-60">Server version</p>
            <p class="font-medium break-words">{{ typeof selectedGame.appVersion === 'string' && selectedGame.appVersion.trim() ? selectedGame.appVersion : 'Unknown' }}</p>
          </div>
          <div>
            <p class="text-xs opacity-60">Repository</p>
            <p class="font-medium">{{ selectedGame.repoName }}</p>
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
          :disabled="detailsLoading || importBusyId !== null || imports.isImporting(selectedGame.repoId, 'game', selectedGame.id)"
          @click="importSelected(selectedGame)"
        >
          <span
            v-if="imports.isImporting(selectedGame.repoId, 'game', selectedGame.id)"
            class="loading loading-spinner loading-xs"
          ></span>
          Import
        </button>
      </div>
    </div>
  </div>
  <RepoCompatibilityWarning v-if="importWarning" :name="importWarning.item.name" kind="game"
    :compatibility="importWarning.compatibility" @cancel="cancelImport" @confirm="confirmImport" />
</template>
