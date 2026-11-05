<script setup lang="ts">
import { ref, onMounted, computed } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute, useRouter } from 'vue-router';
import { useActivitiesStore } from '../stores/activities';
import { useGamesStore } from '../stores/games';
import { useEventsStore } from '../stores/events';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import DatePickerField from '../components/DatePickerField.vue';



const route = useRoute();
const router = useRouter();
const activitiesStore = useActivitiesStore();
const gamesStore = useGamesStore();
const eventsStore = useEventsStore();
const { activities: storeActivities } = storeToRefs(activitiesStore);
const { games: storeGames } = storeToRefs(gamesStore);
const { events: storeEvents } = storeToRefs(eventsStore);

const loading = ref(true);
const formError = ref('');

const form = ref({
  title: '',
  description: '',
  startTime: '',
  duration: '',
  gameId: '',
  eventId: '',
});

const eventOptions = computed(() => {
  const options = [{ value: '', label: 'No event linked' }];
  for (const event of storeEvents.value) options.push({ value: event.id, label: event.name });
  return options;
});

const autoTitleGameId = ref<string | null>(null);
const games = storeGames;
const activities = storeActivities;

const gameOptions = computed(() => {
  const options = [{ value: '', label: 'No game linked' }];
  for (const game of games.value) options.push({ value: game.id, label: game.name });
  return options;
});

const selectedGame = computed(() => {
  if (!form.value.gameId) return null;
  return games.value.find((g) => g.id === form.value.gameId) || null;
});

function gameImg(game: (typeof games.value)[number]): string | null {
  return game.icon || game.imageCard || game.headerImage || null;
}

function toLocalDatetime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDurationShort(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const parts: string[] = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  return parts.join(' ');
}

function gameName(gameId: string): string {
  return games.value.find((g) => g.id === gameId)?.name || '';
}

function parseDuration(input: string): number | null {
  if (!input.trim()) return null;
  let totalMs = 0;
  const parts = input.toLowerCase().match(/(\d+)\s*(h|m|s)/g);
  if (!parts) return null;
  for (const part of parts) {
    const match = part.match(/(\d+)\s*(h|m|s)/);
    if (!match) continue;
    const value = parseInt(match[1]!, 10);
    const unit = match[2];
    if (unit === 'h') totalMs += value * 3_600_000;
    else if (unit === 'm') totalMs += value * 60_000;
    else if (unit === 's') totalMs += value * 1000;
  }
  return totalMs > 0 ? totalMs : null;
}

const eventTimeRange = computed(() => {
  if (!form.value.eventId) return null;
  const event = storeEvents.value.find((e: typeof storeEvents.value[number]) => e.id === form.value.eventId);
  if (!event) return null;
  return {
    min: new Date(event.startDate),
    max: new Date(new Date(event.endDate).setHours(23, 59, 59, 999)),
  };
});

const computedEndTime = computed(() => {
  if (!form.value.startTime || !form.value.duration) return null;
  const durationMs = parseDuration(form.value.duration);
  if (!durationMs) return null;
  return new Date(new Date(form.value.startTime).getTime() + durationMs);
});

function formatEndTime(): string {
  const end = computedEndTime.value;
  if (!end) return '';
  return end.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}



function onGameEditGameChange(val: string | number) {
  const newGameId = String(val);
  const oldGameId = form.value.gameId;
  form.value.gameId = newGameId;
  if (!newGameId) {
    if (autoTitleGameId.value && form.value.title === `Playing ${gameName(autoTitleGameId.value)}`) {
      form.value.title = '';
    }
    autoTitleGameId.value = null;
    return;
  }
  const game = games.value.find((g) => g.id === newGameId);
  if (!game) return;
  if (!form.value.title || autoTitleGameId.value) {
    form.value.title = `Playing ${game.name}`;
    autoTitleGameId.value = newGameId;
  }
}

async function load() {
  loading.value = true;
  const id = route.params.id as string;
  const activity = await activitiesStore.fetchActivity(id);
  if (activity) {
    const durationMs = new Date(activity.endTime).getTime() - new Date(activity.startTime).getTime();
    form.value = {
      title: activity.title,
      description: activity.description || '',
      startTime: toLocalDatetime(new Date(activity.startTime)),
      duration: formatDurationShort(durationMs),
      gameId: activity.gameId || '',
      eventId: activity.eventId || '',
    };
    if (activity.gameId && activity.title === `Playing ${gameName(activity.gameId)}`) {
      autoTitleGameId.value = activity.gameId;
    }
  }
  loading.value = false;
}

async function save() {
  formError.value = '';

  if (!form.value.startTime) {
    formError.value = 'Start time is required';
    return;
  }
  const durationMs = parseDuration(form.value.duration);
  if (!durationMs || durationMs <= 0) {
    formError.value = 'Duration is required (e.g. 1h, 30m, 60s)';
    return;
  }

  const start = new Date(form.value.startTime);
  const end = new Date(start.getTime() + durationMs);

  try {
    await activitiesStore.updateActivity(route.params.id as string, {
      title: form.value.title || undefined,
      description: form.value.description || null,
      startTime: start.toISOString(),
      endTime: end.toISOString(),
      gameId: form.value.gameId || null,
      eventId: form.value.eventId || null,
    });
    router.push('/activities');
  } catch {
    formError.value = 'Failed to save activity. Please try again.';
  }
}

onMounted(async () => {
  if (games.value.length === 0) {
    await gamesStore.fetchGames({ perPage: 100 });
  }
  if (activities.value.length === 0) {
    await activitiesStore.fetchActivities();
  }
  await eventsStore.fetchEvents({ perPage: 100 });
  await load();
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>Edit Activity</template>

    <template #actions>
      <router-link to="/activities" class="btn btn-sm btn-ghost">Cancel</router-link>
    </template>

    <div v-if="formError" class="alert alert-error text-sm py-2 mb-4">
      {{ formError }}
    </div>

    <div class="card bg-base-100 shadow-md max-w-2xl">
      <div class="card-body space-y-4">
        <!-- Game selector with image preview -->
        <div class="flex items-start gap-4">
          <div class="flex-1">
            <FormField
              :model-value="form.gameId"
              label="Game"
              id="activity-game"
              name="gameId"
              variant="select"
              :options="gameOptions"
              @update:model-value="onGameEditGameChange"
            />
          </div>
          <div
            v-if="selectedGame"
            class="w-24 h-24 rounded-lg overflow-hidden bg-base-300 flex-shrink-0 border border-base-300"
          >
            <img
              v-if="gameImg(selectedGame)"
              :src="gameImg(selectedGame)!"
              :alt="selectedGame.name"
              class="w-full h-full object-cover"
            />
            <div
              v-else
              class="w-full h-full flex items-center justify-center text-2xl opacity-20"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-8 h-8"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M12 12h.01"/><path d="M17 12h.01"/><path d="M7 12h.01"/></svg>
            </div>
          </div>
        </div>

        <FormField
          v-model="form.eventId"
          label="Event"
          id="activity-event"
          name="eventId"
          variant="select"
          :options="eventOptions"
        />

        <FormField
          v-model="form.title"
          label="Title"
          id="activity-title"
          name="title"
          placeholder="Activity title"
        />

        <FormField
          v-model="form.description"
          label="Description"
          id="activity-description"
          name="description"
          variant="textarea"
          :rows="3"
        />

        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <DatePickerField
            v-model="form.startTime"
            label="Start Time"
            id="activity-start"
            name="startTime"
            :enable-time="true"
            :min-date="eventTimeRange?.min"
            :max-date="eventTimeRange?.max"
            required
          />
          <FormField
            v-model="form.duration"
            label="Duration"
            id="activity-duration"
            name="duration"
            placeholder="e.g. 1h, 30m"
            required
          />
          <div class="form-control">
            <span class="label-text">End Time</span>
            <p class="text-sm opacity-70 pt-2">
              {{ formatEndTime() || 'Set start + duration' }}
            </p>
          </div>
        </div>

        <div class="card-actions justify-end mt-4">
          <router-link to="/activities" class="btn btn-ghost">Cancel</router-link>
          <button class="btn btn-primary" @click="save">Save Changes</button>
        </div>
      </div>
    </div>
  </PageLayout>
</template>
