import { defineStore } from 'pinia';
import { ref, computed, watch, onScopeDispose } from 'vue';
import { wsService } from '../services/websocket';
import { useAuthStore } from './auth';
import * as reposApi from '../api/repos';
import type {
  Repo,
  RemoteGameSummary,
  RemoteGameDetail,
  RemoteServerSummary,
  RemoteServerDetail,
  RepoHealth,
  AggregatedRemoteGame,
  RepoFetchStatus,
  CreateRepoPayload,
  UpdateRepoPayload,
  ListReposParams,
  ListRemoteGamesParams,
  ListAllRemoteGamesParams,
  ListRemoteServersParams,
  RepoUploadJob,
  RepoUploadUpdate,
} from '../api/repos';
import type { Game } from '../api/games';
import type { Server } from '../api/servers';

/**
 * Upstream repositories may omit optional fields; fill in safe defaults so
 * views never have to guard against undefined collections or sizes. The
 * generic preserves provenance fields (repoId/repoName) added during
 * aggregation.
 */
function normalizeRemoteGame<T extends RemoteGameSummary>(game: T): T {
  const size = Number(game.size);
  return {
    ...game,
    type: typeof game.type === 'string' && game.type.length > 0 ? game.type : 'Other',
    status: typeof game.status === 'string' && game.status.length > 0 ? game.status : 'Unknown',
    description: game.description ?? null,
    needsKey: Boolean(game.needsKey),
    executables: Array.isArray(game.executables) ? game.executables : [],
    size: Number.isFinite(size) ? size : 0,
    updatedAt: game.updatedAt || '',
  };
}

/**
 * Remote servers carry no images and their summary is a flat record; fill in
 * safe defaults so views never have to guard against undefined sizes or
 * missing game links.
 */
function normalizeRemoteServer<T extends RemoteServerSummary>(server: T): T {
  const size = Number(server.size);
  return {
    ...server,
    name: typeof server.name === 'string' && server.name.length > 0 ? server.name : 'Unnamed Server',
    gameId: server.gameId ?? null,
    gameName: server.gameName ?? null,
    gamedigType: server.gamedigType ?? null,
    status: server.status ?? null,
    size: Number.isFinite(size) ? size : 0,
    updatedAt: server.updatedAt || '',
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

  // Remote games state (single repo)
  const remoteGames = ref<RemoteGameSummary[]>([]);
  const remoteMeta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const remoteLoading = ref(false);
  const remoteSearchTerm = ref('');

  // Remote games state (all repos aggregated)
  const allRemoteGames = ref<AggregatedRemoteGame[]>([]);
  const allRemoteMeta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const allRemoteLoading = ref(false);
  const allRemoteSearchTerm = ref('');
  const repoStatuses = ref<RepoFetchStatus[]>([]);
  const allRemoteTruncated = ref(false);

  // In-flight imports keyed by "repoId:gameId" so the same game id from two
  // different repositories never shares spinner state.
  const importingKeys = ref<string[]>([]);

  // In-flight uploads (local game -> repo) and removals (repo -> gone), keyed
  // by "repoId:gameId".
  const uploadingKeys = ref<string[]>([]);
  const removingKeys = ref<string[]>([]);

  const auth = useAuthStore();
  const uploadJobs = ref<RepoUploadJob[]>([]);
  const uploadInstanceId = ref<string | null>(null);
  const uploadSyncErrors = ref<Record<number, string>>({});
  const uploadConnected = ref(wsService.connected);
  const dismissedUploadIds = ref<string[]>([]);
  const uploadRepos = new Set<number>();
  const snapshotRequests = new Map<number, number>();
  let uploadGeneration = 0;
  let uploadEventSequence = 0;
  let uploadAuthGeneration = 0;
  let repoRequestId = 0;

  function setUploadInstance(instanceId: string) {
    if (uploadInstanceId.value === instanceId) return;
    uploadInstanceId.value = instanceId;
    uploadJobs.value = [];
    dismissedUploadIds.value = [];
    uploadGeneration++;
  }

  function mergeUpload(job: RepoUploadJob) {
    const index = uploadJobs.value.findIndex((item) => item.id === job.id);
    const previous = uploadJobs.value[index];
    if (previous && previous.revision >= job.revision) return;
    if (index < 0) uploadJobs.value.push(job);
    else uploadJobs.value[index] = job;
  }

  async function fetchUploadJobs(repoId: number) {
    if (auth.user?.role !== 'admin') return;
    uploadRepos.add(repoId);
    const request = (snapshotRequests.get(repoId) ?? 0) + 1;
    snapshotRequests.set(repoId, request);
    const generation = uploadGeneration;
    const sequence = uploadEventSequence;
    const userId = auth.user.id;
    const authGeneration = uploadAuthGeneration;
    const initialRevisions = new Map(uploadJobs.value
      .filter((job) => job.repoId === repoId).map((job) => [job.id, job.revision]));
    try {
      const snapshot = await reposApi.listRepoGameUploads(repoId);
      if (authGeneration !== uploadAuthGeneration || auth.user?.id !== userId || auth.user?.role !== 'admin' ||
          snapshotRequests.get(repoId) !== request) return;
      // A newer socket event/instance wins over a snapshot begun earlier.
      if (snapshot.instanceId !== uploadInstanceId.value) {
        if (generation !== uploadGeneration || sequence !== uploadEventSequence) return;
        setUploadInstance(snapshot.instanceId);
      }
      if (snapshot.instanceId !== uploadInstanceId.value) return;
      const retainedIds = new Set(snapshot.items.map((job) => job.id));
      uploadJobs.value = uploadJobs.value.filter((job) => job.repoId !== repoId ||
        retainedIds.has(job.id) || initialRevisions.get(job.id) !== job.revision);
      snapshot.items.forEach(mergeUpload);
      uploadSyncErrors.value = { ...uploadSyncErrors.value, [repoId]: '' };
    } catch {
      if (authGeneration !== uploadAuthGeneration || generation !== uploadGeneration || auth.user?.id !== userId ||
          auth.user?.role !== 'admin' || snapshotRequests.get(repoId) !== request) return;
      uploadSyncErrors.value = {
        ...uploadSyncErrors.value,
        [repoId]: 'Upload status could not be refreshed. Existing statuses may be out of date.',
      };
    }
  }

  function onUploadUpdated(payload: unknown) {
    if (auth.user?.role !== 'admin') return;
    const update = payload as RepoUploadUpdate;
    if (!update?.instanceId || !update.job?.id) return;
    uploadEventSequence++;
    uploadRepos.add(update.job.repoId);
    setUploadInstance(update.instanceId);
    mergeUpload(update.job);
  }

  function refreshUploadJobs() {
    if (auth.user?.role !== 'admin') return;
    uploadRepos.forEach((repoId) => { void fetchUploadJobs(repoId); });
  }

  wsService.on('repo:upload:updated', onUploadUpdated);
  wsService.on('connection:ready', refreshUploadJobs);
  const stopUploadConnection = wsService.onState((connected) => {
    uploadConnected.value = connected;
  });
  watch(() => `${auth.user?.id ?? ''}:${auth.user?.role ?? ''}`, () => {
    clearCurrent();
    uploadAuthGeneration++;
    uploadGeneration++;
    uploadJobs.value = [];
    uploadInstanceId.value = null;
    dismissedUploadIds.value = [];
    uploadingKeys.value = [];
    uploadSyncErrors.value = {};
    snapshotRequests.clear();
    uploadRepos.clear();
  }, { flush: 'sync' });
  onScopeDispose(() => {
    repoRequestId++;
    uploadAuthGeneration++;
    uploadGeneration++;
    wsService.off('repo:upload:updated', onUploadUpdated);
    wsService.off('connection:ready', refreshUploadJobs);
    stopUploadConnection();
  });

  function dismissUpload(id: string) {
    dismissedUploadIds.value = [...dismissedUploadIds.value, id];
  }

  // Remote servers state (single repo)
  const remoteServers = ref<RemoteServerSummary[]>([]);
  const remoteServerMeta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const remoteServerLoading = ref(false);
  const remoteServerSearchTerm = ref('');

  // In-flight server imports/uploads/removals keyed by "repoId:serverId".
  const importingServerKeys = ref<string[]>([]);
  const uploadingServerKeys = ref<string[]>([]);
  const removingServerKeys = ref<string[]>([]);

  const hasRepos = computed(() => repos.value.length > 0);
  const totalPages = computed(() => meta.value.totalPages);
  const remoteTotalPages = computed(() => remoteMeta.value.totalPages);
  const remoteServerTotalPages = computed(() => remoteServerMeta.value.totalPages);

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
    const requestId = ++repoRequestId;
    loading.value = true;
    try {
      const repo = await reposApi.getRepo(id);
      if (requestId !== repoRequestId) return null;
      current.value = repo;
      return current.value;
    } catch {
      if (requestId !== repoRequestId) return null;
      current.value = null;
      return null;
    } finally {
      if (requestId === repoRequestId) loading.value = false;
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
    if (current.value?.id === id) clearCurrent();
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

  let remoteGameRequestId = 0;

  async function fetchRemoteGames(repoId: number, params?: ListRemoteGamesParams) {
    const requestId = ++remoteGameRequestId;
    remoteLoading.value = true;
    try {
      const result = await reposApi.listRemoteGames(repoId, {
        search: remoteSearchTerm.value || undefined,
        ...params,
      });
      if (requestId !== remoteGameRequestId) return;
      remoteGames.value = result.items.map(normalizeRemoteGame);
      remoteMeta.value = result.meta;
    } catch (error) {
      if (requestId === remoteGameRequestId) throw error;
    } finally {
      if (requestId === remoteGameRequestId) remoteLoading.value = false;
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

  function importKey(repoId: number, gameId: string): string {
    return `${repoId}:${gameId}`;
  }

  async function importGame(repoId: number, gameId: string): Promise<Game> {
    const key = importKey(repoId, gameId);
    importingKeys.value = [...importingKeys.value, key];
    try {
      return await reposApi.importRemoteGame(repoId, gameId);
    } finally {
      importingKeys.value = importingKeys.value.filter((k) => k !== key);
    }
  }

  function isImporting(repoId: number, gameId: string): boolean {
    return importingKeys.value.includes(importKey(repoId, gameId));
  }

  async function uploadGameToRepo(repoId: number, gameId: string): Promise<RepoUploadJob | undefined> {
    if (auth.user?.role !== 'admin') return;
    uploadRepos.add(repoId);
    const key = importKey(repoId, gameId);
    const generation = uploadGeneration;
    const sequence = uploadEventSequence;
    const userId = auth.user.id;
    const authGeneration = uploadAuthGeneration;
    uploadingKeys.value = [...uploadingKeys.value, key];
    try {
      const update = await reposApi.startRepoGameUpload(repoId, gameId);
      if (authGeneration !== uploadAuthGeneration || auth.user?.id !== userId || auth.user?.role !== 'admin') return;
      if (update.instanceId !== uploadInstanceId.value &&
          (generation !== uploadGeneration || sequence !== uploadEventSequence)) {
        void fetchUploadJobs(repoId);
        return update.job;
      }
      setUploadInstance(update.instanceId);
      mergeUpload(update.job);
      return update.job;
    } catch (error) {
      // A lost acceptance response does not establish that the upload failed.
      if (authGeneration === uploadAuthGeneration) void fetchUploadJobs(repoId);
      throw error;
    } finally {
      if (authGeneration === uploadAuthGeneration) {
        uploadingKeys.value = uploadingKeys.value.filter((k) => k !== key);
      }
    }
  }

  async function removeGameFromRepo(repoId: number, gameId: string): Promise<void> {
    const key = importKey(repoId, gameId);
    removingKeys.value = [...removingKeys.value, key];
    try {
      await reposApi.removeGameFromRepo(repoId, gameId);
    } finally {
      removingKeys.value = removingKeys.value.filter((k) => k !== key);
    }
  }

  function isUploading(repoId: number, gameId: string): boolean {
    return uploadingKeys.value.includes(importKey(repoId, gameId)) || uploadJobs.value.some(
      (job) => job.repoId === repoId && job.gameId === gameId && job.status === 'running',
    );
  }

  function isRemoving(repoId: number, gameId: string): boolean {
    return removingKeys.value.includes(importKey(repoId, gameId));
  }

  function setRemoteSearch(term: string) {
    remoteSearchTerm.value = term;
  }

  function clearRemoteGames() {
    remoteGameRequestId++;
    remoteLoading.value = false;
    remoteGames.value = [];
    remoteMeta.value = { page: 1, perPage: 20, total: 0, totalPages: 0 };
  }

  function remoteServerKey(repoId: number, serverId: string): string {
    return `${repoId}:${serverId}`;
  }

  let remoteServerRequestId = 0;

  async function fetchRemoteServers(repoId: number, params?: ListRemoteServersParams) {
    // Ignore responses from superseded requests (rapid search / pagination).
    const requestId = ++remoteServerRequestId;
    remoteServerLoading.value = true;
    try {
      const result = await reposApi.listRemoteServers(repoId, {
        search: remoteServerSearchTerm.value || undefined,
        ...params,
      });
      if (requestId !== remoteServerRequestId) return;
      remoteServers.value = result.items.map(normalizeRemoteServer);
      remoteServerMeta.value = result.meta;
    } catch (err) {
      // A superseded request must not surface a stale error over fresh data.
      if (requestId === remoteServerRequestId) throw err;
    } finally {
      if (requestId === remoteServerRequestId) remoteServerLoading.value = false;
    }
  }

  async function fetchRemoteServer(
    repoId: number,
    serverId: string,
  ): Promise<RemoteServerDetail | null> {
    try {
      const detail = await reposApi.getRemoteServer(repoId, serverId);
      return normalizeRemoteServer(detail) as RemoteServerDetail;
    } catch {
      return null;
    }
  }

  async function importServer(repoId: number, serverId: string): Promise<Server> {
    const key = remoteServerKey(repoId, serverId);
    importingServerKeys.value = [...importingServerKeys.value, key];
    try {
      return await reposApi.importRemoteServer(repoId, serverId);
    } finally {
      importingServerKeys.value = importingServerKeys.value.filter((k) => k !== key);
    }
  }

  function isImportingServer(repoId: number, serverId: string): boolean {
    return importingServerKeys.value.includes(remoteServerKey(repoId, serverId));
  }

  async function uploadServerToRepo(
    repoId: number,
    serverId: string,
  ): Promise<RemoteServerDetail> {
    const key = remoteServerKey(repoId, serverId);
    uploadingServerKeys.value = [...uploadingServerKeys.value, key];
    try {
      return await reposApi.uploadServerToRepo(repoId, serverId);
    } finally {
      uploadingServerKeys.value = uploadingServerKeys.value.filter((k) => k !== key);
    }
  }

  async function removeServerFromRepo(repoId: number, serverId: string): Promise<void> {
    const key = remoteServerKey(repoId, serverId);
    removingServerKeys.value = [...removingServerKeys.value, key];
    try {
      await reposApi.removeServerFromRepo(repoId, serverId);
    } finally {
      removingServerKeys.value = removingServerKeys.value.filter((k) => k !== key);
    }
  }

  function isUploadingServer(repoId: number, serverId: string): boolean {
    return uploadingServerKeys.value.includes(remoteServerKey(repoId, serverId));
  }

  function isRemovingServer(repoId: number, serverId: string): boolean {
    return removingServerKeys.value.includes(remoteServerKey(repoId, serverId));
  }

  function setRemoteServerSearch(term: string) {
    remoteServerSearchTerm.value = term;
  }

  function clearRemoteServers() {
    remoteServerRequestId++;
    remoteServers.value = [];
    remoteServerMeta.value = { page: 1, perPage: 20, total: 0, totalPages: 0 };
  }

  let allRemoteRequestId = 0;

  async function fetchAllRemoteGames(params?: ListAllRemoteGamesParams) {
    // Ignore responses from superseded requests (rapid search / pagination).
    const requestId = ++allRemoteRequestId;
    allRemoteLoading.value = true;
    repoStatuses.value = [];
    allRemoteTruncated.value = false;
    try {
      const result = await reposApi.listAllRemoteGames({
        search: allRemoteSearchTerm.value || undefined,
        ...params,
      });
      if (requestId !== allRemoteRequestId) return;
      allRemoteGames.value = result.items.map((item) => normalizeRemoteGame(item));
      allRemoteMeta.value = result.meta;
      repoStatuses.value = result.repos;
      allRemoteTruncated.value = Boolean(result.truncated);
    } catch (err) {
      // A superseded request must not surface a stale error over fresh data.
      if (requestId === allRemoteRequestId) throw err;
    } finally {
      if (requestId === allRemoteRequestId) allRemoteLoading.value = false;
    }
  }

  function setAllRemoteSearch(term: string) {
    allRemoteSearchTerm.value = term;
  }

  function clearAllRemoteGames() {
    allRemoteRequestId++;
    allRemoteGames.value = [];
    allRemoteMeta.value = { page: 1, perPage: 20, total: 0, totalPages: 0 };
    allRemoteSearchTerm.value = '';
    repoStatuses.value = [];
    allRemoteTruncated.value = false;
  }

  function clearCurrent() {
    repoRequestId++;
    current.value = null;
    loading.value = false;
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
    allRemoteGames,
    allRemoteMeta,
    allRemoteLoading,
    allRemoteSearchTerm,
    repoStatuses,
    allRemoteTruncated,
    importingKeys,
    uploadingKeys,
    uploadJobs,
    uploadInstanceId,
    uploadSyncErrors,
    uploadConnected,
    dismissedUploadIds,
    removingKeys,
    remoteServers,
    remoteServerMeta,
    remoteServerLoading,
    remoteServerSearchTerm,
    importingServerKeys,
    uploadingServerKeys,
    removingServerKeys,
    // Getters
    hasRepos,
    totalPages,
    remoteTotalPages,
    remoteServerTotalPages,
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
    fetchAllRemoteGames,
    importGame,
    isImporting,
    uploadGameToRepo,
    fetchUploadJobs,
    dismissUpload,
    removeGameFromRepo,
    isUploading,
    isRemoving,
    setRemoteSearch,
    setAllRemoteSearch,
    clearRemoteGames,
    clearAllRemoteGames,
    fetchRemoteServers,
    fetchRemoteServer,
    importServer,
    isImportingServer,
    uploadServerToRepo,
    removeServerFromRepo,
    isUploadingServer,
    isRemovingServer,
    setRemoteServerSearch,
    clearRemoteServers,
    clearCurrent,
  };
});
