import { defineStore } from 'pinia';
import { ref, computed, onScopeDispose } from 'vue';
import { isAxiosError } from 'axios';
import * as gamesApi from '../api/games';
import type {
  Game,
  GameInput,
  ListGamesParams,
  PaginatedGames,
  FinderGame,
  FinderAssets,
  SteamMatch,
  GameKey,
  ClaimedKeyInfo,
  AdminKeyList,
  UserKeyStatus,
  AdminUserOption,
} from '../api/games';
import { wsService } from '../services/websocket';

export const useGamesStore = defineStore('games', () => {
  // State
  const games = ref<Game[]>([]);
  const current = ref<Game | null>(null);
  const meta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const loading = ref(false);
  const searchTerm = ref('');
  let listParams: ListGamesParams | null = null;
  let listRequest = 0;
  let detailRequest = 0;
  let detailId: string | null = null;

  // Game keys state
  const adminKeys = ref<GameKey[]>([]);
  const myClaimedKey = ref<ClaimedKeyInfo | null>(null);
  const availableKeyCount = ref(0);
  const keysLoading = ref(false);
  const usersList = ref<AdminUserOption[]>([]);

  // Game finder import state
  const finderConfigured = ref({ rawg: false, steamgriddb: false, igdb: false });
  const finderResults = ref<FinderGame[]>([]);
  const finderAssets = ref<FinderAssets | null>(null);
  const finderLoading = ref(false);
  const finderError = ref('');

  function wsOn(type: string, handler: (payload: unknown) => void) {
    wsService.on(type, handler);
    onScopeDispose(() => wsService.off(type, handler));
  }

  wsOn('game:created', refreshGames);

  wsOn('game:updated', (payload) => {
    const game = payload as Game;
    // Update in list if present
    const idx = games.value.findIndex((g) => g.id === game.id);
    if (idx !== -1) games.value[idx] = game;
    // Update current if it's the same game
    if ((detailId ?? current.value?.id) === game.id) {
      detailRequest++;
      current.value = game;
    }
    refreshGames();
  });

  wsOn('game:deleted', (payload) => {
    const { id } = payload as { id: string };
    games.value = games.value.filter((g) => g.id !== id);
    if ((detailId ?? current.value?.id) === id) {
      detailRequest++;
      current.value = null;
    }
    refreshGames();
  });

  const unsubscribeState = wsService.onState((connected) => {
    if (!connected) return;
    refreshGames();
    const id = detailId ?? current.value?.id;
    if (id) {
      void fetchGame(id).catch((error) => {
        console.error('Failed to refresh game after reconnecting', error);
      });
    }
  });
  onScopeDispose(() => {
    unsubscribeState();
    listRequest++;
    detailRequest++;
  });

  // Key events: trigger refetches when keys change for the currently viewed game
  // Views can subscribe to these via the store state or re-fetch as needed
  wsOn('key:added', (payload) => {
    const { gameId } = payload as { gameId: string; key: GameKey };
    // If we're viewing this game's keys, refetch
    if (current.value?.id === gameId) {
      fetchKeys(gameId, true);
    }
  });

  wsOn('key:claimed', (payload) => {
    const { gameId } = payload as { gameId: string; keyId: number; userId: number };
    if (current.value?.id === gameId) {
      fetchKeys(gameId, false);
    }
    // Update available count if we're tracking it
    if (current.value?.id === gameId) {
      availableKeyCount.value = Math.max(0, availableKeyCount.value - 1);
    }
  });

  wsOn('key:assigned', (payload) => {
    const { gameId } = payload as { gameId: string; key: GameKey };
    if (current.value?.id === gameId) {
      fetchKeys(gameId, true);
    }
  });

  wsOn('key:unassigned', (payload) => {
    const { gameId } = payload as { gameId: string; keyId: number };
    if (current.value?.id === gameId) {
      fetchKeys(gameId, true);
      availableKeyCount.value += 1;
    }
  });

  wsOn('key:deleted', (payload) => {
    const { gameId } = payload as { gameId: string; keyId: number };
    if (current.value?.id === gameId) {
      adminKeys.value = adminKeys.value.filter((k) => k.id !== (payload as { keyId: number }).keyId);
    }
  });

  // Getters
  const hasGames = computed(() => games.value.length > 0);
  const totalPages = computed(() => meta.value.totalPages);

  // Actions
  async function loadGames(params: ListGamesParams) {
    const request = ++listRequest;
    const result: PaginatedGames = await gamesApi.listGames(params);
    if (request !== listRequest) return;
    const lastPage = Math.max(1, result.meta.totalPages);
    if (result.meta.page > lastPage) {
      listParams = { ...params, page: lastPage };
      return loadGames(listParams);
    }
    games.value = result.items;
    meta.value = result.meta;
  }

  function refreshGames() {
    if (!listParams) return;
    void loadGames(listParams).catch((error) => {
      console.error('Failed to refresh games after a live update', error);
    });
  }

  async function fetchGames(params?: ListGamesParams) {
    listParams = { page: 1, perPage: 20, search: searchTerm.value || undefined, ...params };
    loading.value = true;
    try {
      await loadGames(listParams);
    } finally {
      loading.value = false;
    }
  }

  async function fetchGame(id: string) {
    detailId = id;
    const request = ++detailRequest;
    loading.value = true;
    try {
      const game = await gamesApi.getGame(id);
      if (request === detailRequest) {
        current.value = game;
        return game;
      }
      // A live update/deletion of this selection supersedes the GET. A
      // different selection must not leak its record into this request's result.
      if (detailId === id) return current.value?.id === id ? current.value : null;
      return game;
    } catch (error) {
      if (!isAxiosError(error) || error.response?.status !== 404) throw error;
      if (request === detailRequest) current.value = null;
      return null;
    } finally {
      loading.value = false;
    }
  }

  async function createGame(payload: GameInput) {
    const game = await gamesApi.createGame(payload);
    refreshGames();
    return game;
  }

  async function updateGame(id: string, payload: GameInput) {
    const updated = await gamesApi.updateGame(id, payload);
    // A save may finish after navigation selected another game's detail read.
    // Keep the mutation's list/result updates without retargeting that selection.
    if ((detailId ?? current.value?.id) === id) {
      detailRequest++;
      current.value = updated;
    }
    // Update in list if present
    const idx = games.value.findIndex((g) => g.id === id);
    if (idx !== -1) games.value[idx] = updated;
    refreshGames();
    return updated;
  }

  async function takeOverGame(id: string) {
    const updated = await gamesApi.takeOverGame(id);
    if ((detailId ?? current.value?.id) === id) {
      detailRequest++;
      current.value = updated;
    }
    const index = games.value.findIndex((game) => game.id === id);
    if (index !== -1) games.value[index] = updated;
    refreshGames();
    return updated;
  }

  async function deleteGame(id: string) {
    await gamesApi.deleteGame(id);
    games.value = games.value.filter((g) => g.id !== id);
    if (current.value?.id === id) {
      detailRequest++;
      current.value = null;
    }
    refreshGames();
  }

  async function uploadImages(files: Record<string, File>) {
    return gamesApi.uploadGameImages(files);
  }

  async function uploadArchive(file: File) {
    return gamesApi.uploadGameArchive(file);
  }

  async function exportGame(id: string) {
    await gamesApi.exportGame(id);
  }

  function setSearch(term: string) {
    searchTerm.value = term;
  }

  function clearCurrent() {
    detailId = null;
    detailRequest++;
    current.value = null;
  }

  // Steam search for Steam App ID
  const steamMatches = ref<SteamMatch[]>([]);
  const selectedSteamMatch = ref<SteamMatch | null>(null);

  // SteamGridDB search for matching
  const sgdbMatches = ref<FinderGame[]>([]);

  // Game finder actions
  async function checkFinderStatus() {
    finderConfigured.value = await gamesApi.getFinderStatus();
  }

  async function searchGameFinder(term: string) {
    finderError.value = '';
    finderLoading.value = true;
    try {
      finderResults.value = await gamesApi.searchFinder(term);
    } catch {
      finderResults.value = [];
      finderError.value = 'Game search is temporarily unavailable. Please try again.';
    } finally {
      finderLoading.value = false;
    }
  }

  async function searchSgdb(term: string) {
    try {
      sgdbMatches.value = await gamesApi.searchSteamGridDb(term);
    } catch {
      sgdbMatches.value = [];
    }
  }

  async function searchSteam(term: string) {
    try {
      steamMatches.value = await gamesApi.searchSteamStore(term);
    } catch {
      steamMatches.value = [];
    }
  }

  async function fetchFinderDetails(provider: string, externalId: string) {
    return await gamesApi.getFinderDetails(provider, externalId);
  }

  async function fetchFinderAssets(gameId: string) {
    finderLoading.value = true;
    try {
      finderAssets.value = await gamesApi.getFinderAssets(gameId);
    } catch {
      finderAssets.value = null;
    } finally {
      finderLoading.value = false;
    }
  }

  async function importFromFinder(payload: {
    rawgId?: string;
    igdbId?: string;
    sgdbId?: string;
    steamAppId?: string;
    assets?: { grid?: number; hero?: number; logo?: number; icon?: number };
    overrides?: Record<string, unknown>;
  }) {
    const game = await gamesApi.importFromFinder(payload);
    refreshGames();
    finderAssets.value = null;
    finderResults.value = [];
    return game;
  }

  function clearFinderSearch() {
    finderResults.value = [];
    finderAssets.value = null;
    finderError.value = '';
    sgdbMatches.value = [];
    steamMatches.value = [];
  }

  function clearAssets() {
    finderAssets.value = null;
  }

  // Game keys actions
  async function fetchKeys(gameId: string, isAdmin: boolean) {
    keysLoading.value = true;
    try {
      const result = await gamesApi.listKeys(gameId);
      if (isAdmin && 'keys' in result) {
        adminKeys.value = (result as AdminKeyList).keys;
      } else if (!isAdmin && 'claimedKey' in result) {
        const userResult = result as UserKeyStatus;
        myClaimedKey.value = userResult.claimedKey;
        availableKeyCount.value = userResult.availableCount;
      }
    } finally {
      keysLoading.value = false;
    }
  }

  async function addKeyToGame(gameId: string, key: string) {
    const newKey = await gamesApi.addKey(gameId, key);
    adminKeys.value.push(newKey);
    return newKey;
  }

  async function claimGameKey(gameId: string) {
    const claimed = await gamesApi.claimKey(gameId);
    myClaimedKey.value = claimed;
    availableKeyCount.value = Math.max(0, availableKeyCount.value - 1);
    return claimed;
  }

  async function deleteKeyFromGame(gameId: string, keyId: number) {
    await gamesApi.deleteKey(gameId, keyId);
    adminKeys.value = adminKeys.value.filter((k) => k.id !== keyId);
  }

  async function assignKeyToUser(gameId: string, keyId: number, userId: number) {
    const updated = await gamesApi.assignKey(gameId, keyId, userId);
    const idx = adminKeys.value.findIndex((k) => k.id === keyId);
    if (idx !== -1) adminKeys.value[idx] = updated;
    return updated;
  }

  async function unassignKeyFromUser(gameId: string, keyId: number) {
    const updated = await gamesApi.unassignKey(gameId, keyId);
    const idx = adminKeys.value.findIndex((k) => k.id === keyId);
    if (idx !== -1) adminKeys.value[idx] = updated;
    return updated;
  }

  async function fetchUsers() {
    usersList.value = await gamesApi.listUsers();
  }

  function clearKeys() {
    adminKeys.value = [];
    myClaimedKey.value = null;
    availableKeyCount.value = 0;
  }

  return {
    // State
    games,
    current,
    meta,
    loading,
    searchTerm,
    adminKeys,
    myClaimedKey,
    availableKeyCount,
    keysLoading,
    usersList,
    finderConfigured,
    finderResults,
    finderAssets,
    finderLoading,
    finderError,
    sgdbMatches,
    steamMatches,
    selectedSteamMatch,
    // Getters
    hasGames,
    totalPages,
    // Actions
    fetchGames,
    fetchGame,
    createGame,
    updateGame,
    takeOverGame,
    deleteGame,
    uploadImages,
    uploadArchive,
    exportGame,
    setSearch,
    clearCurrent,
    fetchKeys,
    fetchUsers,
    addKeyToGame,
    claimGameKey,
    deleteKeyFromGame,
    assignKeyToUser,
    unassignKeyFromUser,
    clearKeys,
    checkFinderStatus,
    searchGameFinder,
    searchSgdb,
    searchSteam,
    fetchFinderDetails,
    fetchFinderAssets,
    clearAssets,
    importFromFinder,
    clearFinderSearch,
  };
});
