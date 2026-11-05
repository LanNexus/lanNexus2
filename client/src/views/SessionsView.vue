<script setup lang="ts">
import { onMounted, computed, ref, onUnmounted } from 'vue';
import { storeToRefs } from 'pinia';
import { usePlaySessionsStore } from '../stores/play-sessions';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';
import { getAvatarUrl } from '../api/avatars';
import { wsService } from '../services/websocket';

const store = usePlaySessionsStore();
const { allSessions, meta, stats, loading } = storeToRefs(store);

const showActiveOnly = ref(false);
const currentPage = ref(1);
const now = ref(Date.now());

let timer: ReturnType<typeof setInterval> | null = null;

function refreshAll() {
  store.fetchStats();
  loadSessions();
}

// WebSocket live updates
wsService.on('session:started', refreshAll);
wsService.on('session:ended', refreshAll);

async function loadSessions() {
  await store.fetchAllSessions({
    mode: showActiveOnly.value ? 'active' : undefined,
    page: currentPage.value,
  });
}

function handleFilterChange() {
  currentPage.value = 1;
  loadSessions();
}

function handlePageChange(page: number) {
  currentPage.value = page;
  loadSessions();
}

function liveDuration(session: { startedAt: string; endedAt: string | null; duration: number | null }): string {
  if (session.endedAt && session.duration !== null) {
    return formatDuration(session.duration);
  }
  const seconds = Math.floor((now.value - new Date(session.startedAt).getTime()) / 1000);
  return formatDuration(seconds);
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ${seconds % 60}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

function formatTime(dateStr: string): string {
  return new Date(dateStr).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const avatarCache = new Map<string, string>();

function avatarSrc(session: { userEmail: string; avatarOptions?: Record<string, unknown> | null }): string {
  const key = session.userEmail;
  if (!avatarCache.has(key)) {
    avatarCache.set(key, getAvatarUrl(session.avatarOptions || { seed: session.userEmail }, 'svg'));
  }
  return avatarCache.get(key)!;
}

const maxTopGameSeconds = computed(() => {
  if (!stats.value?.topGames.length) return 1;
  return Math.max(...stats.value.topGames.map((g) => g.totalSeconds));
});

onMounted(async () => {
  await Promise.all([store.fetchStats(), loadSessions()]);
  timer = setInterval(() => {
    now.value = Date.now();
    store.fetchStats();
  }, 5000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>Game Sessions</template>
    <template #subtitle>Who's playing what — now and historically</template>

    <!-- Stats Banner -->
    <div v-if="stats" class="stats shadow mb-6">
      <div class="stat">
        <div class="stat-title">Currently Playing</div>
        <div class="stat-value text-lg text-primary">{{ stats.activeSessions }}</div>
      </div>
      <div class="stat">
        <div class="stat-title">Total Sessions</div>
        <div class="stat-value text-lg">{{ stats.totalSessions }}</div>
      </div>
      <div class="stat">
        <div class="stat-title">Games Played</div>
        <div class="stat-value text-lg">{{ stats.uniqueGames }}</div>
      </div>
      <div class="stat">
        <div class="stat-title">Total Hours</div>
        <div class="stat-value text-lg">{{ stats.totalHours }}h</div>
      </div>
    </div>

    <!-- Top Games -->
    <div v-if="stats && stats.topGames.length > 0" class="mb-6">
      <div class="bg-base-100 rounded-xl p-6 shadow">
        <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide mb-4">Most Played Games</h3>
        <div class="space-y-3">
          <div v-for="game in stats.topGames" :key="game.gameId" class="flex items-center gap-3">
            <span class="text-sm font-medium w-40 truncate">{{ game.gameName }}</span>
            <div class="flex-1 bg-base-200 rounded-full h-3 overflow-hidden">
              <div
                class="bg-primary h-full rounded-full transition-all"
                :style="{ width: `${(game.totalSeconds / maxTopGameSeconds) * 100}%` }"
              ></div>
            </div>
            <span class="text-xs opacity-60 w-20 text-right">{{ formatDuration(game.totalSeconds) }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Filter -->
    <div class="flex justify-between items-center mb-4">
      <div class="flex gap-2">
        <button
          class="btn btn-sm"
          :class="!showActiveOnly ? 'btn-primary' : 'btn-outline'"
          @click="showActiveOnly = false; handleFilterChange()"
        >
          All Sessions
        </button>
        <button
          class="btn btn-sm"
          :class="showActiveOnly ? 'btn-primary' : 'btn-outline'"
          @click="showActiveOnly = true; handleFilterChange()"
        >
          Currently Playing
        </button>
      </div>
    </div>

    <!-- Sessions Table -->
    <div class="bg-base-100 rounded-xl shadow overflow-hidden">
      <div class="overflow-x-auto">
        <table class="table table-sm">
          <thead>
            <tr>
              <th>User</th>
              <th>Game</th>
              <th>Started</th>
              <th>Duration</th>
              <th class="w-16">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="session in allSessions" :key="session.id">
              <td>
                <div class="flex items-center gap-2">
                  <div class="w-8 h-8 rounded-lg overflow-hidden bg-base-300 flex-shrink-0">
                    <img :src="avatarSrc(session)" :alt="session.userName || session.userEmail" class="w-full h-full object-cover" />
                  </div>
                  <span class="font-medium text-sm">{{ session.userName || session.userEmail }}</span>
                </div>
              </td>
              <td>
                <div class="flex items-center gap-2">
                  <div v-if="session.gameIcon" class="w-8 h-8 rounded-lg overflow-hidden bg-base-300 flex-shrink-0">
                    <img :src="session.gameIcon" :alt="session.gameName" class="w-full h-full object-cover" />
                  </div>
                  <span class="text-sm opacity-80">{{ session.gameName }}</span>
                </div>
              </td>
              <td class="text-sm opacity-60">{{ formatTime(session.startedAt) }}</td>
              <td class="text-sm">
                <span :class="!session.endedAt ? 'text-success font-medium' : ''">
                  {{ liveDuration(session) }}
                </span>
              </td>
              <td>
                <span
                  class="badge badge-sm"
                  :class="session.endedAt ? 'badge-ghost' : 'badge-success'"
                >
                  {{ session.endedAt ? 'Done' : 'Playing' }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Empty state -->
      <div v-if="!loading && allSessions.length === 0" class="text-center py-12">
        <div class="text-4xl mb-2 opacity-20">🎮</div>
        <p class="text-sm opacity-50">
          {{ showActiveOnly ? 'No one is playing right now.' : 'No sessions recorded yet.' }}
        </p>
      </div>
    </div>

    <!-- Pagination -->
    <Pagination
      v-if="meta.totalPages > 1"
      :current-page="currentPage"
      :total-pages="meta.totalPages"
      @page-change="handlePageChange"
    />
  </PageLayout>
</template>
