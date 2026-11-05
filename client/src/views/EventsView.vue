<script setup lang="ts">
import { onMounted, computed } from 'vue';
import { useRouter } from 'vue-router';
import { useEventsStore } from '../stores/events';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';
import EventCard from '../components/EventCard.vue';

const router = useRouter();
const store = useEventsStore();
const auth = useAuthStore();
const { events, meta, loading } = storeToRefs(store);

const canManage = computed(() => {
  const role = auth.user?.role;
  return role === 'moderator' || role === 'admin';
});

function onPageChange(page: number) {
  store.fetchEvents({ page });
}

function goToCreate() {
  router.push('/events/new');
}

function confirmDelete(event: { id: string; name: string }) {
  if (confirm(`Delete "${event.name}"? This will not delete its activities.`)) {
    store.removeEvent(event.id);
  }
}

onMounted(() => {
  store.fetchEvents();
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>Events</template>
    <template #subtitle>Upcoming LAN events and gatherings</template>

    <template #actions>
      <button v-if="canManage" class="btn btn-sm btn-primary" @click="goToCreate">
        Add Event
      </button>
    </template>

    <!-- Events grid -->
    <div v-if="store.hasEvents" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      <div v-for="event in events" :key="event.id" class="relative">
        <EventCard :event="event" />
        <div
          v-if="canManage"
          class="absolute top-2 right-2 flex gap-1"
        >
          <router-link
            :to="`/events/${event.id}/edit`"
            class="btn btn-xs btn-ghost"
          >
            Edit
          </router-link>
          <button
            class="btn btn-xs btn-error"
            @click="confirmDelete(event)"
          >
            Delete
          </button>
        </div>
      </div>
    </div>

    <!-- Empty state -->
    <div v-else-if="!loading" class="flex flex-col items-center justify-center py-16">
      <p class="text-sm opacity-50">No events scheduled yet.</p>
      <button v-if="canManage" class="btn btn-sm btn-primary mt-4" @click="goToCreate">
        Add Event
      </button>
    </div>

    <Pagination
      v-if="store.totalPages > 1"
      :total-pages="store.totalPages"
      :current-page="meta.page"
      @page-change="onPageChange"
    />
  </PageLayout>
</template>
