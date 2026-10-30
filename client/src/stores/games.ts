import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import * as gamesApi from '../api/games';
import type { Game, ListGamesParams, PaginatedGames } from '../api/games';

export const useGamesStore = defineStore('games', () => {
  // State
  const games = ref<Game[]>([]);
  const current = ref<Game | null>(null);
  const meta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const loading = ref(false);
  const searchTerm = ref('');

  // Getters
  const hasGames = computed(() => games.value.length > 0);
  const totalPages = computed(() => meta.value.totalPages);

  // Actions
  async function fetchGames(params?: ListGamesParams) {
    loading.value = true;
    try {
      const result: PaginatedGames = await gamesApi.listGames({
        search: searchTerm.value || undefined,
        ...params,
      });
      games.value = result.items;
      meta.value = result.meta;
    } finally {
      loading.value = false;
    }
  }

  async function fetchGame(id: string) {
    loading.value = true;
    try {
      current.value = await gamesApi.getGame(id);
      return current.value;
    } catch {
      current.value = null;
      return null;
    } finally {
      loading.value = false;
    }
  }

  async function createGame(payload: Partial<Game>) {
    const game = await gamesApi.createGame(payload);
    games.value.unshift(game);
    return game;
  }

  async function updateGame(id: string, payload: Partial<Game>) {
    const updated = await gamesApi.updateGame(id, payload);
    current.value = updated;
    // Update in list if present
    const idx = games.value.findIndex((g) => g.id === id);
    if (idx !== -1) games.value[idx] = updated;
    return updated;
  }

  async function deleteGame(id: string) {
    await gamesApi.deleteGame(id);
    games.value = games.value.filter((g) => g.id !== id);
    if (current.value?.id === id) current.value = null;
  }

  async function uploadImages(files: Record<string, File>) {
    return gamesApi.uploadGameImages(files);
  }

  function setSearch(term: string) {
    searchTerm.value = term;
  }

  function clearCurrent() {
    current.value = null;
  }

  return {
    // State
    games,
    current,
    meta,
    loading,
    searchTerm,
    // Getters
    hasGames,
    totalPages,
    // Actions
    fetchGames,
    fetchGame,
    createGame,
    updateGame,
    deleteGame,
    uploadImages,
    setSearch,
    clearCurrent,
  };
});
