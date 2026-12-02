<script setup lang="ts">
import { onMounted, ref, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useEventsStore } from '../stores/events';
import { useAuthStore } from '../stores/auth';
import { storeToRefs } from 'pinia';
import PageLayout from '../components/PageLayout.vue';
import CloudEventTicketOrders from '../components/CloudEventTicketOrders.vue';
import type { EventMember, EventUser } from '../api/events';

interface EventActivity {
  id: string;
  title: string;
  description: string | null;
  startTime: string;
  endTime: string;
  gameId: string | null;
  eventId: string | null;
  gameName?: string | null;
  gameIcon?: string | null;
  gameHeroImage?: string | null;
}
import { getAvatarUrl } from '../api/avatars';

const route = useRoute();
const router = useRouter();
const store = useEventsStore();
const auth = useAuthStore();
const { current, loading, members } = storeToRefs(store);
const { user: authUser } = storeToRefs(auth);

const activities = ref<EventActivity[]>([]);
const activitiesLoading = ref(false);

const canManage = computed(() => {
  const role = authUser.value?.role;
  return role === 'moderator' || role === 'admin';
});



function formatDate(dateStr: string): string {
  return new Date(dateStr.slice(0, 10) + 'T00:00:00').toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatDateTime(dateStr: string): string {
  const d = new Date(dateStr.replace(' ', 'T'));
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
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

function confirmDelete() {
  if (current.value && confirm(`Delete "${current.value.name}"?`)) {
    store.removeEvent(current.value.id);
    router.push('/events');
  }
}

const userSearch = ref('');
const userResults = ref<EventUser[]>([]);
const userSearchLoading = ref(false);
let searchTimeout: ReturnType<typeof setTimeout> | undefined;

function onSearchInput() {
  clearTimeout(searchTimeout);
  userResults.value = [];
  if (!userSearch.value.trim()) return;
  searchTimeout = setTimeout(doSearch, 300);
}

async function doSearch() {
  if (!current.value || !userSearch.value.trim()) return;
  userSearchLoading.value = true;
  try {
    userResults.value = await store.searchUsers(current.value.id, userSearch.value.trim());
  } finally {
    userSearchLoading.value = false;
  }
}

async function addUser(userId: number) {
  if (!current.value) return;
  await store.addMember(current.value.id, userId);
  userSearch.value = '';
  userResults.value = [];
}

async function removeMember(userId: number) {
  if (!current.value) return;
  await store.removeMember(current.value.id, userId);
}



onMounted(async () => {
  const id = route.params.id as string;
  await store.fetchEvent(id);
  activitiesLoading.value = true;
  try {
    activities.value = await store.fetchEventActivities(id);
  } finally {
    activitiesLoading.value = false;
  }
  await store.fetchMembers(id);
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>{{ current?.name ?? 'Loading...' }}</template>

    <template #actions>
      <div v-if="canManage" class="flex gap-2">
        <router-link
          v-if="current"
          :to="`/events/${current.id}/edit`"
          class="btn btn-sm btn-ghost"
        >
          Edit
        </router-link>
        <button v-if="current" class="btn btn-sm btn-error" @click="confirmDelete">
          Delete
        </button>
      </div>
    </template>

    <div v-if="current" class="flex flex-col gap-6">
      <!-- Event info -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <img v-if="current.logoUrl" :src="current.logoUrl" alt="" class="mb-3 h-28 w-full object-contain object-left" />
          <div v-if="current.description" class="text-sm opacity-70 mb-3">
            {{ current.description }}
          </div>
          <dl v-if="current.venue || current.ticketTypes?.length || current.prices" class="mb-3 grid gap-4 sm:grid-cols-2">
            <div v-if="current.venue">
              <dt class="text-sm font-semibold">Venue</dt>
              <dd class="whitespace-pre-wrap break-words">{{ current.venue }}</dd>
            </div>
            <div v-if="current.ticketTypes?.length || current.prices">
              <dt class="text-sm font-semibold">Tickets</dt>
              <dd v-if="current.ticketTypes?.length">
                <ul class="space-y-2">
                  <li v-for="(ticket, index) in current.ticketTypes" :key="index" class="break-words">
                    <span class="font-medium">{{ ticket.name }}</span>
                    <span v-if="ticket.pricing === 'fixed'" class="block text-sm opacity-80">{{ ticket.price }}</span>
                    <span v-else-if="ticket.price" class="block text-sm opacity-80">Pay what you want · Suggested: {{ ticket.price }}</span>
                    <span v-else class="block text-sm opacity-80">Free · Pay what you want</span>
                  </li>
                </ul>
              </dd>
              <dd v-else class="whitespace-pre-wrap break-words">{{ current.prices }}</dd>
            </div>
          </dl>
          <div class="stats shadow">
            <div class="stat">
              <div class="stat-title">Starts</div>
              <div class="stat-value text-lg">{{ formatDateTime(current.startDate) }}</div>
            </div>
            <div class="stat">
              <div class="stat-title">Ends</div>
              <div class="stat-value text-lg">{{ formatDateTime(current.endDate) }}</div>
            </div>
            <div class="stat">
              <div class="stat-title">Activities</div>
              <div class="stat-value text-lg">{{ current.activityCount }}</div>
            </div>
          </div>
        </div>
      </div>

      <CloudEventTicketOrders v-if="canManage && current.id === route.params.id" :key="current.id" :event-id="current.id" />

      <!-- Members -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="text-lg font-semibold opacity-80 mb-3">Members ({{ members.length }})</h2>

          <div v-if="members.length > 0" class="space-y-2">
            <div
              v-for="member in members"
              :key="member.userId"
              class="flex items-center gap-3"
            >
              <div class="w-10 h-10 rounded-full overflow-hidden bg-base-300 flex-shrink-0 border border-base-300">
                <img
                  v-if="member.avatarOptions"
                  :src="getAvatarUrl(member.avatarOptions)"
                  :alt="member.displayName || member.email || 'Player'"
                  class="w-full h-full"
                />
                <div
                  v-else
                  class="w-full h-full flex items-center justify-center text-sm opacity-40"
                >
                  {{ (member.displayName || member.email || '?').charAt(0).toUpperCase() }}
                </div>
              </div>
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2">
                  <span class="font-medium text-sm truncate">
                    {{ member.displayName || member.email }}
                  </span>
                  <span
                    v-if="member.role === 'admin'"
                    class="badge badge-xs badge-error"
                  >
                    {{ member.role }}
                  </span>
                  <span
                    v-else-if="member.role === 'moderator'"
                    class="badge badge-xs badge-primary"
                  >
                    {{ member.role }}
                  </span>
                </div>
              </div>
              <button
                v-if="canManage"
                class="btn btn-ghost btn-xs text-error"
                @click="removeMember(member.userId)"
              >
                &times;
              </button>
            </div>
          </div>

          <p v-else class="text-sm opacity-50">No members yet.</p>

          <!-- Add member (mod+) -->
          <div v-if="canManage" class="mt-4 pt-4 border-t border-base-300">
            <div class="relative">
              <input
                v-model="userSearch"
                type="text"
                placeholder="Search users to add..."
                class="input input-bordered input-sm w-full"
                @input="onSearchInput"
              />
              <div
                v-if="userResults.length > 0 || userSearchLoading"
                class="absolute z-10 top-full left-0 right-0 mt-1 bg-base-100 border border-base-300 rounded-lg shadow-lg max-h-60 overflow-auto"
              >
                <div v-if="userSearchLoading" class="flex justify-center py-3">
                  <span class="loading loading-spinner loading-sm"></span>
                </div>
                <button
                  v-for="user in userResults"
                  v-else
                  :key="user.id"
                  class="w-full flex items-center gap-3 px-3 py-2 hover:bg-base-200 text-left"
                  @click="addUser(user.id)"
                >
                  <div class="w-8 h-8 rounded-full overflow-hidden bg-base-300 flex-shrink-0 border border-base-300">
                    <img
                      v-if="user.avatarOptions"
                      :src="getAvatarUrl(user.avatarOptions)"
                      :alt="user.displayName || user.email || 'Player'"
                      class="w-full h-full"
                    />
                    <div
                      v-else
                      class="w-full h-full flex items-center justify-center text-xs opacity-40"
                    >
                      {{ (user.displayName || user.email || '?').charAt(0).toUpperCase() }}
                    </div>
                  </div>
                  <span class="text-sm truncate">{{ user.displayName || user.email }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Activities in this event -->
      <div>
        <h2 class="text-lg font-semibold mb-3 opacity-80">Activities</h2>

        <div v-if="activitiesLoading" class="flex justify-center py-8">
          <span class="loading loading-spinner loading-md"></span>
        </div>

        <div v-else-if="activities.length > 0" class="space-y-3">
          <div
            v-for="activity in activities"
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
                    <router-link :to="`/activities/${activity.id}`" class="font-semibold link link-hover">
                      {{ activity.title }}
                    </router-link>
                    <span v-if="activity.gameName" class="badge badge-sm badge-primary">
                      {{ activity.gameName }}
                    </span>
                  </div>
                  <p v-if="activity.description" class="text-sm opacity-70 mt-1 line-clamp-2">
                    {{ activity.description }}
                  </p>
                  <p class="text-sm opacity-50 mt-1">
                    {{ formatTime(activity.startTime) }}
                    <span class="opacity-60">({{ formatDuration(activity.startTime, activity.endTime) }})</span>
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div v-else class="flex flex-col items-center justify-center py-8">
          <p class="text-sm opacity-50">No activities scheduled for this event yet.</p>
        </div>
      </div>
    </div>
  </PageLayout>
</template>
