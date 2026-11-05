<script setup lang="ts">
import { onMounted, onUnmounted, computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useDashboardStore } from '../stores/dashboard';
import DashboardPanel from '../components/DashboardPanel.vue';
import ActiveGameCard from '../components/ActiveGameCard.vue';
import ActivityCard from '../components/ActivityCard.vue';
import { getAvatarUrl } from '../api/avatars';

const TAB_INTERVAL = 10_000;
const TICK_INTERVAL = 100;

const store = useDashboardStore();
const { data } = storeToRefs(store);

const now = ref(Date.now());
const activeTab = ref(0);
const tabProgress = ref(0);
let timer: ReturnType<typeof setInterval> | null = null;

const nowDisplay = computed(() => data.value?.now ?? null);
const nextEvent = computed(() => data.value?.next ?? null);
const activeGames = computed(() => data.value?.activeGames ?? []);
const upcomingEvents = computed(() => data.value?.upcomingEvents ?? []);
const stats = computed(() => data.value?.stats ?? null);

function formatTime(dateStr: string): string {
  return new Date(dateStr).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function eventTimeRange(start: string, end: string): string {
  return `${formatTime(start)} – ${formatTime(end)}`;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ${Math.round(seconds % 60)}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

const avatarCache = new Map<string, string>();
function avatarSrc(email: string, avatarOptions?: Record<string, unknown> | null): string {
  if (!avatarCache.has(email)) {
    avatarCache.set(email, getAvatarUrl(avatarOptions || { seed: email }, 'svg'));
  }
  return avatarCache.get(email)!;
}

function switchTab() {
  activeTab.value = (activeTab.value + 1) % 3;
  tabProgress.value = 0;
}

function setTab(idx: number) {
  activeTab.value = idx;
  tabProgress.value = 0;
}

onMounted(async () => {
  await store.fetchDashboard();
  timer = setInterval(() => {
    now.value = Date.now();
    tabProgress.value += TICK_INTERVAL;
    if (tabProgress.value >= TAB_INTERVAL) {
      switchTab();
    }
  }, TICK_INTERVAL);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <div class="h-screen w-screen bg-base-200 p-8 flex flex-col gap-8 overflow-hidden">
    <!-- Top: Now / Next -->
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-8 flex-shrink-0">
      <!-- NOW -->
      <DashboardPanel v-if="nowDisplay" badge="NOW" badge-class="badge-primary" :hero-image="nowDisplay?.gameHeroImage" :header-image="nowDisplay?.gameHeaderImage" :logo="nowDisplay?.gameLogo">
        <template #info>
          <div class="space-y-2">
            <h1 v-if="!nowDisplay.gameLogo" class="text-4xl font-bold truncate">{{ nowDisplay.title || nowDisplay.gameName }}</h1>
            <p v-if="nowDisplay.description" class="text-xl opacity-80 line-clamp-2">
              {{ nowDisplay.description }}
            </p>
            <p v-if="nowDisplay.type === 'activity'" class="text-xl opacity-80">
              {{ eventTimeRange(nowDisplay.startTime!, nowDisplay.endTime!) }}
            </p>
            <p v-else class="text-xl opacity-80">
              {{ nowDisplay.playerCount }} player{{ nowDisplay.playerCount !== 1 ? 's' : '' }} online
            </p>
            <div v-if="nowDisplay.players.length > 0" class="flex items-center gap-2 pt-2 flex-wrap">
              <div
                v-for="player in nowDisplay.players"
                :key="player.userEmail"
                class="w-10 h-10 rounded-lg overflow-hidden ring-2 ring-white/30 flex-shrink-0"
              >
                <img :src="avatarSrc(player.userEmail, player.avatarOptions)" :alt="player.userName || player.userEmail" class="w-full h-full object-cover" />
              </div>
            </div>
          </div>
        </template>
      </DashboardPanel>

      <DashboardPanel v-else badge="NOW" badge-class="badge-primary">
        <div class="flex items-center justify-center h-full">
          <p class="text-3xl opacity-40">Nothing happening right now</p>
        </div>
      </DashboardPanel>

      <!-- NEXT -->
      <DashboardPanel v-if="nextEvent" badge="NEXT" badge-class="badge-secondary" :hero-image="nextEvent?.gameHeroImage" :header-image="nextEvent?.gameHeaderImage" :logo="nextEvent?.gameLogo">
        <template #info>
          <div class="space-y-2">
            <h2 v-if="!nextEvent.gameLogo" class="text-4xl font-bold truncate">{{ nextEvent.title }}</h2>
            <p v-if="nextEvent.description" class="text-xl opacity-80 line-clamp-2">
              {{ nextEvent.description }}
            </p>
            <p class="text-lg opacity-80">
              {{ eventTimeRange(nextEvent.startTime, nextEvent.endTime) }}
            </p>
            <div v-if="nextEvent.players.length > 0" class="flex items-center gap-2 pt-2 flex-wrap">
              <div
                v-for="player in nextEvent.players"
                :key="player.userEmail"
                class="w-10 h-10 rounded-lg overflow-hidden ring-2 ring-white/30 flex-shrink-0"
              >
                <img :src="avatarSrc(player.userEmail, player.avatarOptions)" :alt="player.userName || player.userEmail" class="w-full h-full object-cover" />
              </div>
            </div>
          </div>
        </template>
      </DashboardPanel>

      <DashboardPanel v-else badge="NEXT" badge-class="badge-secondary">
        <div class="flex items-center justify-center h-full">
          <p class="text-3xl opacity-40">No upcoming events</p>
        </div>
      </DashboardPanel>
    </div>

    <!-- Tabs + content -->
    <div class="flex-1 rounded-2xl shadow-lg min-h-0 grid grid-rows-[auto_1fr_auto] overflow-hidden border border-base-300">
      <div class="tabs tabs-boxed bg-base-100 rounded-none p-3 flex-shrink-0">
        <button class="tab text-xl font-bold flex-1" :class="activeTab === 0 ? 'tab-active' : ''" @click="setTab(0)">
          Active Games <span class="badge badge-sm ml-1">{{ activeGames.length }}</span>
        </button>
        <button class="tab text-xl font-bold flex-1" :class="activeTab === 1 ? 'tab-active' : ''" @click="setTab(1)">
          Coming Up <span class="badge badge-sm ml-1">{{ upcomingEvents.length }}</span>
        </button>
        <button class="tab text-xl font-bold flex-1" :class="activeTab === 2 ? 'tab-active' : ''" @click="setTab(2)">
          Stats
        </button>
      </div>

      <div class="min-h-0 overflow-y-auto p-6 bg-base-100">
        <div v-show="activeTab === 0" class="grid grid-cols-3 lg:grid-cols-6 gap-4 auto-rows-min content-start">
          <div v-for="game in activeGames" :key="game.gameId" class="h-48">
            <ActiveGameCard
              :hero-image="game.gameHeroImage"
              :header-image="game.gameHeaderImage"
              :logo="game.gameLogo"
              :icon="game.gameIcon"
              :name="game.gameName"
              :player-count="game.playerCount"
              :players="game.players"
            />
          </div>
          <div v-if="activeGames.length === 0" class="col-span-full flex items-center justify-center">
            <p class="text-2xl opacity-40">No active games</p>
          </div>
        </div>

        <div v-show="activeTab === 1" class="grid grid-cols-3 lg:grid-cols-6 gap-4 auto-rows-min content-start">
          <div v-for="event in upcomingEvents" :key="event.id" class="h-48">
            <ActivityCard
              :hero-image="event.gameHeroImage"
              :header-image="event.gameHeaderImage"
              :logo="event.gameLogo"
              :icon="event.gameIcon"
              :title="event.title"
              :time-range="eventTimeRange(event.startTime, event.endTime)"
            />
          </div>
          <div v-if="upcomingEvents.length === 0" class="col-span-full flex items-center justify-center">
            <p class="text-2xl opacity-40">No upcoming events</p>
          </div>
        </div>

        <!-- Stats tab -->
        <div v-show="activeTab === 2" class="h-full flex flex-col gap-6">
          <div v-if="stats" class="stats shadow w-full">
            <div class="stat">
              <div class="stat-title">Active Players</div>
              <div class="stat-value text-3xl text-primary">{{ stats.activePlayers }}</div>
            </div>
            <div class="stat">
              <div class="stat-title">Sessions Today</div>
              <div class="stat-value text-3xl">{{ stats.todaySessions }}</div>
            </div>
            <div class="stat">
              <div class="stat-title">Hours Today</div>
              <div class="stat-value text-3xl">{{ stats.todayHours }}h</div>
            </div>
            <div class="stat">
              <div class="stat-title">All-Time Hours</div>
              <div class="stat-value text-3xl">{{ stats.allTimeHours }}h</div>
            </div>
            <div class="stat">
              <div class="stat-title">Total Players</div>
              <div class="stat-value text-3xl">{{ stats.totalPlayers }}</div>
            </div>
          </div>

          <div v-if="stats?.topGameToday" class="bg-base-200 rounded-xl p-6 flex items-center gap-6">
            <div
              v-if="stats.topGameToday.gameIcon"
              class="w-20 h-20 rounded-xl overflow-hidden bg-base-300 flex-shrink-0"
            >
              <img :src="stats.topGameToday.gameIcon" :alt="stats.topGameToday.gameName" class="w-full h-full object-cover" />
            </div>
            <div class="flex-1">
              <p class="text-lg opacity-60">Most Played Today</p>
              <h3 class="text-3xl font-bold">{{ stats.topGameToday.gameName }}</h3>
              <p class="text-xl opacity-70">{{ formatDuration(stats.topGameToday.totalSeconds) }}</p>
            </div>
          </div>
        </div>
      </div>

      <div class="h-2 bg-base-300 flex-shrink-0">
        <div class="h-full bg-primary transition-all duration-100" :style="{ width: `${(tabProgress / TAB_INTERVAL) * 100}%` }"></div>
      </div>
    </div>
  </div>
</template>
