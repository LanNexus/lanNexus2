import { defineStore } from 'pinia';
import { ref } from 'vue';
import * as sessionsApi from '../api/play-sessions';
import type { PlaySession, SessionStats, PaginatedSessions } from '../api/play-sessions';
import { wsService } from '../services/websocket';

export const usePlaySessionsStore = defineStore('playSessions', () => {
  // State
  const activeSessions = ref<PlaySession[]>([]);
  const gameSessions = ref<PlaySession[]>([]);
  const allSessions = ref<PlaySession[]>([]);
  const meta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const stats = ref<SessionStats | null>(null);
  const loading = ref(false);
  const starting = ref(false);
  const refreshError = ref<string | null>(null);
  let sessionsRequest = 0;
  let statsRequest = 0;
  let loadedGameId: string | null = null;
  let gameSessionsRequest = 0;

  // WebSocket subscriptions
  function refreshGameSessions(payload: unknown) {
    if (loadedGameId && payload && typeof payload === 'object'
      && 'gameId' in payload && payload.gameId === loadedGameId) {
      void fetchGameSessions(loadedGameId);
    }
  }
  wsService.on('session:started', (payload) => {
    refreshGameSessions(payload);
  });

  wsService.on('session:ended', (payload) => {
    refreshGameSessions(payload);
  });
  wsService.on('session:updated', refreshGameSessions);
  wsService.on('connection:ready', () => {
    if (loadedGameId) void fetchGameSessions(loadedGameId);
  });

  function applySnapshot(snapshot: PaginatedSessions & { stats: SessionStats }) {
    ++sessionsRequest;
    ++statsRequest;
    allSessions.value = snapshot.items;
    meta.value = snapshot.meta;
    stats.value = snapshot.stats;
    loading.value = false;
    refreshError.value = null;
  }

  // Actions
  async function startPlaying(gameId: string): Promise<PlaySession | null> {
    starting.value = true;
    try {
      const session = await sessionsApi.startSession(gameId);
      return session;
    } catch {
      return null;
    } finally {
      starting.value = false;
    }
  }

  async function stopPlaying(gameId: string, sessionId: number): Promise<PlaySession | null> {
    try {
      const session = await sessionsApi.endSession(gameId, sessionId);
      return session;
    } catch {
      return null;
    }
  }

  async function fetchGameSessions(gameId: string, active?: boolean) {
    const request = ++gameSessionsRequest;
    loadedGameId = gameId;
    loading.value = true;
    try {
      const result = await sessionsApi.getGameSessions(gameId, active);
      if (request === gameSessionsRequest) gameSessions.value = result;
    } catch {
      if (request === gameSessionsRequest) gameSessions.value = [];
    } finally {
      if (request === gameSessionsRequest) loading.value = false;
    }
  }

  async function fetchAllSessions(params?: { mode?: 'active'; page?: number; perPage?: number }, silent = false) {
    const request = ++sessionsRequest;
    if (!silent) loading.value = true;
    try {
      const result: PaginatedSessions = await sessionsApi.getAllSessions(params);
      if (request !== sessionsRequest) return;
      allSessions.value = result.items;
      meta.value = result.meta;
      refreshError.value = null;
    } catch {
      if (request === sessionsRequest) refreshError.value = 'Could not load game sessions. Reconnect or reload to retry.';
    } finally {
      if (request === sessionsRequest) loading.value = false;
    }
  }

  async function fetchStats() {
    const request = ++statsRequest;
    try {
      const result = await sessionsApi.getSessionStats();
      if (request === statsRequest) stats.value = result;
    } catch {
      if (request === statsRequest) refreshError.value = 'Could not load game statistics. Reconnect or reload to retry.';
    }
  }

  return {
    activeSessions,
    gameSessions,
    allSessions,
    meta,
    stats,
    loading,
    starting,
    refreshError,
    applySnapshot,
    startPlaying,
    stopPlaying,
    fetchGameSessions,
    fetchAllSessions,
    fetchStats,
  };
});
