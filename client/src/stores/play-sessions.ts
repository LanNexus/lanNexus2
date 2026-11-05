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

  // WebSocket subscriptions
  wsService.on('session:started', () => {
    fetchStats();
  });

  wsService.on('session:ended', () => {
    fetchStats();
  });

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
    loading.value = true;
    try {
      gameSessions.value = await sessionsApi.getGameSessions(gameId, active);
    } catch {
      gameSessions.value = [];
    } finally {
      loading.value = false;
    }
  }

  async function fetchAllSessions(params?: { mode?: 'active'; page?: number; perPage?: number }) {
    loading.value = true;
    try {
      const result: PaginatedSessions = await sessionsApi.getAllSessions(params);
      allSessions.value = result.items;
      meta.value = result.meta;
    } catch {
      allSessions.value = [];
    } finally {
      loading.value = false;
    }
  }

  async function fetchStats() {
    try {
      stats.value = await sessionsApi.getSessionStats();
    } catch {
      stats.value = null;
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
    startPlaying,
    stopPlaying,
    fetchGameSessions,
    fetchAllSessions,
    fetchStats,
  };
});
