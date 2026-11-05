<script setup lang="ts">
import { onMounted, computed } from 'vue';
import { storeToRefs } from 'pinia';
import { useActivitiesStore } from '../stores/activities';
import { useAuthStore } from '../stores/auth';
import PageLayout from '../components/PageLayout.vue';
import { Calendar } from 'lucide-vue-next';
import type { Activity } from '../api/activities';

const activitiesStore = useActivitiesStore();
const authStore = useAuthStore();
const { activities, loading } = storeToRefs(activitiesStore);
const { user } = storeToRefs(authStore);

const canManage = computed(() => {
  const role = user.value?.role;
  return role === 'moderator' || role === 'admin';
});

const groupedActivities = computed(() => {
  const groups: { date: string; activities: Activity[] }[] = [];
  for (const activity of activities.value) {
    const dateStr = new Date(activity.startTime).toLocaleDateString(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
    const existing = groups.find((g) => g.date === dateStr);
    if (existing) {
      existing.activities.push(activity);
    } else {
      groups.push({ date: dateStr, activities: [activity] });
    }
  }
  return groups;
});



function confirmDelete(activity: Activity) {
  if (confirm(`Delete "${activity.title}"?`)) {
    activitiesStore.removeActivity(activity.id);
  }
}

function formatTime(start: string): string {
  return new Date(start).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDuration(start: string, end: string): string {
  const ms = new Date(end).getTime() - new Date(start).getTime();
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const parts: string[] = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  return parts.join(' ');
}

onMounted(async () => {
  await activitiesStore.fetchActivities();
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>Activities</template>
    <template #subtitle>Upcoming LAN activities and scheduled sessions</template>

    <template #actions>
      <router-link v-if="canManage" to="/activities/new" class="btn btn-sm btn-primary">
        Add Activity
      </router-link>
    </template>

    <!-- Timeline list -->
    <div v-if="groupedActivities.length > 0" class="space-y-8">
      <div v-for="group in groupedActivities" :key="group.date">
        <h2 class="text-lg font-semibold mb-3 opacity-80">{{ group.date }}</h2>
        <div class="space-y-3">
          <div
            v-for="activity in group.activities"
            :key="activity.id"
            class="card bg-base-100 shadow-md"
          >
            <div class="card-body py-4 px-5">
              <div class="flex items-start gap-4">
                <!-- Game image -->
                <div
                  v-if="activity.gameIcon || activity.gameHeroImage"
                  class="w-16 h-16 rounded-lg overflow-hidden bg-base-300 flex-shrink-0 border border-base-300"
                >
                  <img
                    :src="(activity.gameIcon || activity.gameHeroImage) ?? undefined"
                    :alt="activity.gameName || 'Game'"
                    class="w-full h-full object-cover"
                  />
                </div>

                <!-- Content -->
                <div class="flex-1 min-w-0">
                  <div class="flex items-center gap-2 flex-wrap">
                    <h3 class="font-semibold">{{ activity.title }}</h3>
                    <span
                      v-if="activity.gameName"
                      class="badge badge-sm badge-primary"
                    >
                      {{ activity.gameName }}
                    </span>
                    <router-link
                      v-if="activity.eventId"
                      :to="`/events/${activity.eventId}`"
                      class="badge badge-sm badge-ghost"
                    >
                      Event
                    </router-link>
                  </div>
                  <p v-if="activity.description" class="text-sm opacity-70 mt-1 line-clamp-2">
                    {{ activity.description }}
                  </p>
                  <p class="text-sm opacity-50 mt-1">
                    {{ formatTime(activity.startTime) }}
                    <span class="opacity-60">({{ formatDuration(activity.startTime, activity.endTime) }})</span>
                  </p>
                </div>

                <!-- Actions -->
                <div v-if="canManage" class="flex gap-1 flex-shrink-0">
                  <router-link
                    :to="`/activities/${activity.id}/edit`"
                    class="btn btn-sm btn-ghost"
                  >
                    Edit
                  </router-link>
                  <button
                    class="btn btn-sm btn-error"
                    @click="confirmDelete(activity)"
                  >
                    Delete
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Empty state -->
    <div v-else-if="!loading" class="flex flex-col items-center justify-center py-16">
      <Calendar class="w-10 h-10 mb-2 opacity-20" />
      <p class="text-sm opacity-50">No activities scheduled yet.</p>
      <router-link v-if="canManage" to="/activities/new" class="btn btn-sm btn-primary mt-4">
        Add Activity
      </router-link>
    </div>
  </PageLayout>
</template>
