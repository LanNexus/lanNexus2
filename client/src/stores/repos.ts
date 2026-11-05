import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import * as reposApi from '../api/repos';
import type {
  Repo,
  RemoteGameSummary,
  RemoteGameDetail,
  RepoHealth,
  CreateRepoPayload,
  UpdateRepoPayload,
  ListReposParams,
  ListRemoteGamesParams,
} from '../api/repos';
import type { Game } from '../api/games';

/**
 * Upstream repositories may omit optional fields; fill in safe defaults so
 * views never have to guard against undefined collections or sizes.
 */
function normalizeRemoteGame(game: RemoteGameSummary): RemoteGameSummary {
  return {
    ...game,
    type: typeof game.type === 'string' && game.type.length > 0 ? game.type : 'Other',
    status: typeof game.status === 'string' && game.status.length > 0 ? game.status : 'Unknown',
    description: game.description ?? null,
    needsKey: Boolean(game.needsKey),
    executables: Array.isArray(game.executables) ? game.executables : [],
    size: Number.isFinite(game.size) ? game.size : 0,
    updatedAt: game.updatedAt || '',
  };
}

export const useReposStore = defineStore('repos', () => {
  // Repository list state
  const repos = ref<Repo[]>([]);
  const current = ref<Repo | null>(null);
  const meta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const loading = ref(false);
  const searchTerm = ref('');

  // Health checks keyed by repo id. `healthLoading` tracks in-flight checks so
  // rows can show a spinner without mutating the result map.
  const healthMap = ref<Record<number, RepoHealth>>({});
  const healthLoading = ref<Record<number, boolean>>({});

  // Remote games state
  const remoteGames = ref<RemoteGameSummary[]>([]);
  const remoteMeta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const remoteLoading = ref(false);
  const remoteSearchTerm = ref('');
  const importingIds = ref<string[]>([]);

  const hasRepos = computed(() => repos.value.length > 0);
  const totalPages = computed(() => meta.value.totalPages);
  const remoteTotalPages = computed(() => remoteMeta.value.totalPages);

  async function fetchRepos(params?: ListReposParams) {
    loading.value = true;
    try {
      const result = await reposApi.listRepos({
        search: searchTerm.value || undefined,
        ...params,
      });
      repos.value = result.items;
      meta.value = result.meta;
    } finally {
      loading.value = false;
    }
  }

  async function fetchRepo(id: number) {
    loading.value = true;
    try {
      current.value = await reposApi.getRepo(id);
      return current.value;
    } catch {
      current.value = null;
      return null;
    } finally {
      loading.value = false;
    }
  }

  async function createRepo(payload: CreateRepoPayload) {
    const repo = await reposApi.createRepo(payload);
    repos.value.unshift(repo);
    return repo;
  }

  async function updateRepo(id: number, payload: UpdateRepoPayload) {
    const updated = await reposApi.updateRepo(id, payload);
    current.value = updated;
    const idx = repos.value.findIndex((r) => r.id === id);
    if (idx !== -1) repos.value[idx] = updated;
    return updated;
  }

  async function deleteRepo(id: number) {
    await reposApi.deleteRepo(id);
    repos.value = repos.value.filter((r) => r.id !== id);
    if (current.value?.id === id) current.value = null;
    clearHealth(id);
  }

  /** Check one repo's health and cache the result. Never throws. */
  async function fetchHealth(id: number): Promise<RepoHealth | null> {
    healthLoading.value = { ...healthLoading.value, [id]: true };
    try {
      const health = await reposApi.checkRepoHealth(id);
      healthMap.value = { ...healthMap.value, [id]: health };
      return health;
    } catch {
      // A failed check is still information worth showing: mark it offline.
      const health: RepoHealth = {
        reachable: false,
        latencyMs: 0,
        status: 'unreachable',
        error: 'Health check failed',
      };
      healthMap.value = { ...healthMap.value, [id]: health };
      return null;
    } finally {
      healthLoading.value = { ...healthLoading.value, [id]: false };
    }
  }

  function clearHealth(id: number) {
    if (!(id in healthMap.value)) return;
    const next = { ...healthMap.value };
    delete next[id];
    healthMap.value = next;
  }

  function setSearch(term: string) {
    searchTerm.value = term;
  }

  async function fetchRemoteGames(repoId: number, params?: ListRemoteGamesParams) {
    remoteLoading.value = true;
    try {
      const result = await reposApi.listRemoteGames(repoId, {
        search: remoteSearchTerm.value || undefined,
        ...params,
      });
      remoteGames.value = result.items.map(normalizeRemoteGame);
      remoteMeta.value = result.meta;
    } finally {
      remoteLoading.value = false;
    }
  }

  async function fetchRemoteGame(repoId: number, gameId: string): Promise<RemoteGameDetail | null> {
    try {
      const detail = await reposApi.getRemoteGame(repoId, gameId);
      return normalizeRemoteGame(detail) as RemoteGameDetail;
    } catch {
      return null;
    }
  }

  async function importGame(repoId: number, gameId: string): Promise<Game> {
    importingIds.value = [...importingIds.value, gameId];
    try {
      return await reposApi.importRemoteGame(repoId, gameId);
    } finally {
      importingIds.value = importingIds.value.filter((id) => id !== gameId);
    }
  }

  function isImporting(gameId: string): boolean {
    return importingIds.value.includes(gameId);
  }

  function setRemoteSearch(term: string) {
    remoteSearchTerm.value = term;
  }

  function clearRemoteGames() {
    remoteGames.value = [];
    remoteMeta.value = { page: 1, perPage: 20, total: 0, totalPages: 0 };
  }

  function clearCurrent() {
    current.value = null;
  }

  return {
    // State
    repos,
    current,
    meta,
    loading,
    searchTerm,
    healthMap,
    healthLoading,
    remoteGames,
    remoteMeta,
    remoteLoading,
    remoteSearchTerm,
    importingIds,
    // Getters
    hasRepos,
    totalPages,
    remoteTotalPages,
    // Actions
    fetchRepos,
    fetchRepo,
    createRepo,
    updateRepo,
    deleteRepo,
    fetchHealth,
    clearHealth,
    setSearch,
    fetchRemoteGames,
    fetchRemoteGame,
    importGame,
    isImporting,
    setRemoteSearch,
    clearRemoteGames,
    clearCurrent,
  };
});
