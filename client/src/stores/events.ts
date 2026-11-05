import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import * as eventsApi from '../api/events';
import type { Event, EventMember, EventUser, ListEventsParams, PaginatedEvents } from '../api/events';
import { wsService } from '../services/websocket';

export const useEventsStore = defineStore('events', () => {
  // State
  const events = ref<Event[]>([]);
  const current = ref<Event | null>(null);
  const members = ref<EventMember[]>([]);
  const myEvents = ref<Event[]>([]);
  const meta = ref({ page: 1, perPage: 20, total: 0, totalPages: 0 });
  const loading = ref(false);

  // ── WebSocket subscriptions ───────────────────────────────────────────
  const wsOn = wsService.on.bind(wsService);

  wsOn('event:created', (payload) => {
    const event = payload as Event;
    const exists = events.value.some((e) => e.id === event.id);
    if (!exists) {
      events.value.unshift(event);
      meta.value.total += 1;
      meta.value.totalPages = Math.ceil(meta.value.total / meta.value.perPage);
    }
  });

  wsOn('event:updated', (payload) => {
    const event = payload as Event;
    const idx = events.value.findIndex((e) => e.id === event.id);
    if (idx !== -1) events.value[idx] = event;
    if (current.value?.id === event.id) current.value = event;
  });

  wsOn('event:deleted', (payload) => {
    const { id } = payload as { id: string };
    events.value = events.value.filter((e) => e.id !== id);
    if (current.value?.id === id) current.value = null;
    meta.value.total = Math.max(0, meta.value.total - 1);
    meta.value.totalPages = Math.ceil(meta.value.total / meta.value.perPage);
  });

  // Getters
  const hasEvents = computed(() => events.value.length > 0);
  const totalPages = computed(() => meta.value.totalPages);

  // Actions
  async function fetchEvents(params?: ListEventsParams) {
    loading.value = true;
    try {
      const result: PaginatedEvents = await eventsApi.listEvents(params);
      events.value = result.items;
      meta.value = result.meta;
    } finally {
      loading.value = false;
    }
  }

  async function fetchEvent(id: string) {
    loading.value = true;
    try {
      current.value = await eventsApi.getEvent(id);
      return current.value;
    } catch {
      current.value = null;
      return null;
    } finally {
      loading.value = false;
    }
  }

  async function createEvent(payload: {
    name: string;
    description?: string | null;
    startDate: string;
    endDate: string;
  }) {
    const event = await eventsApi.createEvent(payload);
    return event;
  }

  async function updateEvent(id: string, payload: Partial<Event>) {
    const updated = await eventsApi.updateEvent(id, payload);
    const idx = events.value.findIndex((e) => e.id === id);
    if (idx !== -1) events.value[idx] = updated;
    if (current.value?.id === id) current.value = updated;
    return updated;
  }

  async function removeEvent(id: string) {
    await eventsApi.deleteEvent(id);
    events.value = events.value.filter((e) => e.id !== id);
    if (current.value?.id === id) current.value = null;
  }

  async function fetchEventActivities(id: string) {
    return eventsApi.getEventActivities(id);
  }

  async function fetchMembers(eventId: string) {
    members.value = await eventsApi.listEventMembers(eventId);
  }

  async function join(eventId: string) {
    await eventsApi.joinEvent(eventId);
    await fetchMembers(eventId);
  }

  async function leave(eventId: string) {
    await eventsApi.leaveEvent(eventId);
    await fetchMembers(eventId);
  }

  async function addMember(eventId: string, userId: number) {
    await eventsApi.addEventMember(eventId, userId);
    await fetchMembers(eventId);
  }

  async function removeMember(eventId: string, userId: number) {
    await eventsApi.removeEventMember(eventId, userId);
    await fetchMembers(eventId);
  }

  async function fetchMyEvents() {
    myEvents.value = await eventsApi.getMyEvents();
  }

  async function searchUsers(eventId: string, query: string) {
    return eventsApi.searchEventUsers(eventId, query);
  }

  return {
    // State
    events,
    current,
    members,
    myEvents,
    meta,
    loading,
    // Getters
    hasEvents,
    totalPages,
    // Actions
    fetchEvents,
    fetchEvent,
    createEvent,
    updateEvent,
    removeEvent,
    fetchEventActivities,
    fetchMembers,
    join,
    leave,
    addMember,
    removeMember,
    fetchMyEvents,
    searchUsers,
  };
});
