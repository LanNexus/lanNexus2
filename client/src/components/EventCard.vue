<script setup lang="ts">
import type { Event } from '../api/events';

defineProps<{
  event: Event;
}>();

function formatDate(dateStr: string): string {
  // Extract YYYY-MM-DD to avoid timezone shifting from ISO strings
  const d = new Date(dateStr.slice(0, 10) + 'T00:00:00');
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}
</script>

<template>
  <router-link
    :to="`/events/${event.id}`"
    class="card bg-base-100 shadow-md hover:shadow-xl transition-all"
  >
    <div class="card-body">
      <img v-if="event.logoUrl" :src="event.logoUrl" alt="" class="mb-2 h-20 w-full object-contain object-left" loading="lazy" />
      <h2 class="card-title">{{ event.name }}</h2>
      <p v-if="event.description" class="text-sm opacity-70 line-clamp-2">
        {{ event.description }}
      </p>
      <div class="flex items-center gap-2 mt-2 flex-wrap">
        <span class="badge badge-sm badge-primary">
          {{ formatDate(event.startDate) }} – {{ formatDate(event.endDate) }}
        </span>
        <span class="badge badge-sm badge-ghost">
          {{ event.activityCount }} {{ event.activityCount === 1 ? 'activity' : 'activities' }}
        </span>
      </div>
    </div>
  </router-link>
</template>
