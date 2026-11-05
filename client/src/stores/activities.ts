import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import * as activitiesApi from '../api/activities';
import type { Activity, ListActivitiesParams, PaginatedActivities } from '../api/activities';
import { wsService } from '../services/websocket';

function sortActivities(e: Activity[]) {
  e.sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
}

export const useActivitiesStore = defineStore('activities', () => {
  // State
  const activities = ref<Activity[]>([]);
  const current = ref<Activity | null>(null);
  const meta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const loading = ref(false);

  // ── WebSocket subscriptions ───────────────────────────────────────────
  const wsOn = wsService.on.bind(wsService);

  wsOn('activity:created', (payload) => {
    const activity = payload as Activity;
    const exists = activities.value.some((e) => e.id === activity.id);
    if (!exists) {
      activities.value.unshift(activity);
      activities.value.sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
      meta.value.total += 1;
      meta.value.totalPages = Math.ceil(meta.value.total / meta.value.perPage);
    }
  });

  wsOn('activity:updated', (payload) => {
    const activity = payload as Activity;
    const idx = activities.value.findIndex((e) => e.id === activity.id);
    if (idx !== -1) activities.value[idx] = activity;
    if (current.value?.id === activity.id) current.value = activity;
    sortActivities(activities.value);
  });

  // When a game is deleted, clear game fields on linked activities (DB sets gameId to NULL)
  wsOn('game:deleted', (payload) => {
    const { id: gameId } = payload as { id: string };
    for (const e of activities.value) {
      if (e.gameId === gameId) {
        e.gameId = null;
        e.gameName = null;
        e.gameIcon = null;
        e.gameHeroImage = null;
      }
    }
    if (current.value?.gameId === gameId) {
      current.value = { ...current.value, gameId: null, gameName: null, gameIcon: null, gameHeroImage: null };
    }
  });

  wsOn('activity:deleted', (payload) => {
    const { id } = payload as { id: string };
    activities.value = activities.value.filter((e) => e.id !== id);
    if (current.value?.id === id) current.value = null;
    meta.value.total = Math.max(0, meta.value.total - 1);
    meta.value.totalPages = Math.ceil(meta.value.total / meta.value.perPage);
  });

  // When an event is deleted, clear eventId on linked activities (DB sets eventId to NULL)
  wsOn('event:deleted', (payload) => {
    const { id: eventId } = payload as { id: string };
    for (const e of activities.value) {
      if (e.eventId === eventId) {
        e.eventId = null;
      }
    }
    if (current.value?.eventId === eventId) {
      current.value = { ...current.value, eventId: null };
    }
  });

  // Getters
  const hasActivities = computed(() => activities.value.length > 0);
  const totalPages = computed(() => meta.value.totalPages);

  // Actions
  async function fetchActivities(params?: ListActivitiesParams) {
    loading.value = true;
    try {
      const result: PaginatedActivities = await activitiesApi.listActivities(params);
      activities.value = result.items;
      meta.value = result.meta;
    } finally {
      loading.value = false;
    }
  }

  async function fetchActivity(id: string) {
    loading.value = true;
    try {
      current.value = await activitiesApi.getActivity(id);
      return current.value;
    } catch {
      current.value = null;
      return null;
    } finally {
      loading.value = false;
    }
  }

  async function createActivity(payload: {
    title?: string;
    description?: string | null;
    startTime: string;
    endTime: string;
    gameId?: string | null;
    eventId?: string | null;
  }) {
    const activity = await activitiesApi.createActivity(payload);
    return activity;
  }

  async function updateActivity(id: string, payload: Partial<Activity>) {
    const updated = await activitiesApi.updateActivity(id, payload);
    const idx = activities.value.findIndex((e) => e.id === id);
    if (idx !== -1) activities.value[idx] = updated;
    if (current.value?.id === id) current.value = updated;
    sortActivities(activities.value);
    return updated;
  }

  async function removeActivity(id: string) {
    await activitiesApi.deleteActivity(id);
    activities.value = activities.value.filter((e) => e.id !== id);
    if (current.value?.id === id) current.value = null;
  }

  return {
    // State
    activities,
    current,
    meta,
    loading,
    // Getters
    hasActivities,
    totalPages,
    // Actions
    fetchActivities,
    fetchActivity,
    createActivity,
    updateActivity,
    removeActivity,
  };
});
