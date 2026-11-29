<script setup lang="ts">
import { onMounted, onUnmounted, computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useGamesStore } from '../stores/games';
import { useAuthStore } from '../stores/auth';
import { usePlaySessionsStore } from '../stores/play-sessions';
import { storeToRefs } from 'pinia';
import PageLayout from '../components/PageLayout.vue';
import GameKeys from '../components/GameKeys.vue';
import LibraryFileAttachments from '../components/LibraryFileAttachments.vue';
import type { PlaySession } from '../api/play-sessions';
import { getAvatarUrl } from '../api/avatars';
import type { Game } from '../api/games';

const route = useRoute();
const router = useRouter();
const store = useGamesStore();
const authStore = useAuthStore();
const sessionsStore = usePlaySessionsStore();
const loadedGame = ref<Game | null>(null);
const loading = ref(false);
const error = ref('');
const id = computed(() => String(route.params.id ?? ''));
const game = computed(() => loadedGame.value?.id === id.value ? loadedGame.value : null);
const { user } = storeToRefs(authStore);
const gameSessions = computed(() => game.value
  ? sessionsStore.gameSessions.filter((session) => session.gameId === game.value!.id) : []);

const isAdmin = computed(() => user.value?.role === 'admin');
const isAuthenticated = computed(() => !!user.value);

const SCRIPT_TABS = [
  { key: 'install', label: 'Install' },
  { key: 'uninstall', label: 'Uninstall' },
  { key: 'play', label: 'Play' },
  { key: 'join', label: 'Join Server' },
  { key: 'stop', label: 'Stop' },
  { key: 'query', label: 'Query' },
] as const;

let generation = 0;
const showDeleteModal = ref(false);
const deleting = ref(false);
const actionLoading = ref(false);
const exporting = ref(false);
const now = ref(Date.now());

let timer: ReturnType<typeof setInterval> | null = null;

const myActiveSession = computed(() => {
  if (!user.value) return null;
  return gameSessions.value.find(
    (s) => s.userId === user.value!.id && !s.endedAt,
  ) ?? null;
});

const activeSessions = computed(() =>
  gameSessions.value.filter((s) => !s.endedAt),
);

async function handleDelete() {
  if (!isAdmin.value || !game.value || deleting.value) return;
  const targetId = game.value.id;
  const request = generation;
  deleting.value = true;
  try {
    await store.deleteGame(targetId);
    if (request === generation) router.push('/games');
  } catch {
    if (request === generation) error.value = 'Failed to delete game.';
  } finally {
    if (request === generation) {
      deleting.value = false;
      showDeleteModal.value = false;
    }
  }
}

function openDeleteModal() {
  if (!isAdmin.value || !game.value) return;
  showDeleteModal.value = true;
}

async function handleExport() {
  if (!isAdmin.value || !game.value || exporting.value) return;
  const targetId = game.value.id;
  const request = generation;
  exporting.value = true;
  try {
    await store.exportGame(targetId);
  } catch {
    if (request === generation) error.value = 'Failed to export game.';
  } finally {
    if (request === generation) exporting.value = false;
  }
}

async function handlePlay() {
  if (!isAuthenticated.value || !game.value || actionLoading.value) return;
  const targetId = game.value.id;
  const request = generation;
  actionLoading.value = true;
  try {
    await sessionsStore.startPlaying(targetId);
    if (request === generation) await sessionsStore.fetchGameSessions(targetId);
  } finally {
    if (request === generation) actionLoading.value = false;
  }
}

async function handleStop() {
  if (!isAuthenticated.value || !game.value || !myActiveSession.value || actionLoading.value) return;
  const targetId = game.value.id;
  const sessionId = myActiveSession.value.id;
  const request = generation;
  actionLoading.value = true;
  try {
    await sessionsStore.stopPlaying(targetId, sessionId);
    if (request === generation) await sessionsStore.fetchGameSessions(targetId);
  } finally {
    if (request === generation) actionLoading.value = false;
  }
}

function avatarSrc(session: PlaySession): string {
  return getAvatarUrl(session.avatarOptions || { seed: String(session.userId) }, 'svg');
}

function formatDuration(session: PlaySession): string {
  const seconds = session.duration ?? Math.floor((now.value - new Date(session.startedAt).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

watch(id, async (targetId) => {
  const request = ++generation;
  loadedGame.value = null;
  error.value = '';
  showDeleteModal.value = false;
  deleting.value = false;
  exporting.value = false;
  actionLoading.value = false;
  loading.value = true;
  try {
    const result = await store.fetchGame(targetId);
    if (request !== generation || result?.id !== targetId) return;
    loadedGame.value = result;
    await sessionsStore.fetchGameSessions(targetId);
  } catch {
    if (request === generation) error.value = 'Failed to load game.';
  } finally {
    if (request === generation) loading.value = false;
  }
}, { immediate: true, flush: 'sync' });

// Keep live updates for the verified record, never another route's late result.
watch(() => store.current, (current) => {
  if (!game.value) return;
  if (current === null) {
    loadedGame.value = null;
    showDeleteModal.value = false;
  }
  else if (current.id === id.value) loadedGame.value = current;
}, { flush: 'sync' });

onMounted(() => {
  timer = setInterval(() => { now.value = Date.now(); }, 5000);
});

onUnmounted(() => {
  generation++;
  if (timer) clearInterval(timer);
});
</script>

<template>
  <PageLayout :loading="loading">
    <div v-if="error" role="alert" class="alert alert-error text-sm py-2 mb-4">{{ error }}</div>
    <template v-if="game">
      <!-- Breadcrumb -->
      <div class="text-sm opacity-70 mb-4">
        <router-link to="/games" class="link link-hover">Games</router-link>
        <span class="mx-1">/</span>
        <span>{{ game.name }}</span>
      </div>

      <!-- Hero banner with logo overlay -->
      <div v-if="game.heroImage || game.headerImage || game.logo" class="mb-6 -mt-2 relative h-64 rounded-xl shadow-md overflow-hidden bg-base-300">
        <!-- Background banner -->
        <img
          v-if="game.heroImage || game.headerImage"
          :src="game.heroImage || game.headerImage!"
          :alt="game.name"
          class="absolute inset-0 w-full h-full object-cover"
        />
        <!-- Logo overlay, left center -->
        <div v-if="game.logo" class="absolute inset-y-0 left-0 flex items-center pl-8">
          <img :src="game.logo" :alt="`${game.name} logo`" class="max-h-40 max-w-xs object-contain drop-shadow-lg" />
        </div>
      </div>

      <!-- Title + badges (hidden if hero or logo exists) -->
      <div v-if="!game.heroImage && !game.logo" class="mb-6">
        <h1 class="text-3xl font-bold">{{ game.name }}</h1>
      </div>

      <!-- Description with box art -->
      <div class="flex gap-6 mb-6">
        <div class="bg-base-100 rounded-xl p-6 shadow flex-[2]">
          <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide mb-2">Description</h3>
          <p class="opacity-80 whitespace-pre-line">{{ game.description || 'No description provided.' }}</p>
        </div>
        <div
          v-if="game.imageCard"
          class="flex-shrink-0 w-72"
        >
          <div class="card bg-base-100 shadow-md overflow-hidden">
            <img
              :src="game.imageCard"
              :alt="`${game.name} card`"
              class="w-full h-auto"
            />
          </div>
        </div>
      </div>

      <!-- External IDs -->
      <div v-if="game.rawgId || game.igdbId || game.steamGridDbId || game.steamAppId" class="mb-6">
        <div class="bg-base-100 rounded-xl p-6 shadow">
          <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide mb-3">External IDs</h3>
          <table class="table table-sm">
            <tbody>
              <tr v-if="game.rawgId">
                <td class="font-medium text-sm opacity-60 w-32">RAWG</td>
                <td class="font-mono text-sm">
                  <a
                    :href="`https://rawg.io/games/${game.rawgId}`"
                    target="_blank"
                    rel="noopener"
                    class="link link-hover"
                  >
                    {{ game.rawgId }}
                  </a>
                </td>
              </tr>
              <tr v-if="game.igdbId">
                <td class="font-medium text-sm opacity-60 w-32">IGDB</td>
                <td class="font-mono text-sm">
                  <a
                    :href="`https://www.igdb.com/games/${game.igdbId}`"
                    target="_blank"
                    rel="noopener"
                    class="link link-hover"
                  >
                    {{ game.igdbId }}
                  </a>
                </td>
              </tr>
              <tr v-if="game.steamGridDbId">
                <td class="font-medium text-sm opacity-60 w-32">SteamGridDB</td>
                <td class="font-mono text-sm">
                  <a
                    :href="`https://www.steamgriddb.com/game/${game.steamGridDbId}`"
                    target="_blank"
                    rel="noopener"
                    class="link link-hover"
                  >
                    {{ game.steamGridDbId }}
                  </a>
                </td>
              </tr>
              <tr v-if="game.steamAppId">
                <td class="font-medium text-sm opacity-60 w-32">Steam</td>
                <td class="font-mono text-sm">
                  <a
                    :href="`https://store.steampowered.com/app/${game.steamAppId}`"
                    target="_blank"
                    rel="noopener"
                    class="link link-hover"
                  >
                    {{ game.steamAppId }}
                  </a>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Details grid -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
        <div class="bg-base-100 rounded-xl p-6 shadow">
          <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide mb-3">Details</h3>
          <dl class="space-y-2">
            <div class="flex justify-between">
              <dt class="opacity-60 text-sm">Type</dt>
              <dd class="font-medium text-sm">{{ game.type || '—' }}</dd>
            </div>
            <div class="flex justify-between">
              <dt class="opacity-60 text-sm">Status</dt>
              <dd><span class="badge" :class="game.status === 'Published' ? 'badge-success' : 'badge-ghost'">{{ game.status }}</span></dd>
            </div>
            <div class="flex justify-between">
              <dt class="opacity-60 text-sm">Key Required</dt>
              <dd><span v-if="game.needsKey" class="badge badge-warning">Yes</span><span v-else class="opacity-60 text-sm">No</span></dd>
            </div>
            <div v-if="game.archive" class="flex justify-between">
              <dt class="opacity-60 text-sm">Archive</dt>
              <dd><a :href="game.archive" target="_blank" rel="noopener" class="link link-hover text-sm">Download</a></dd>
            </div>
            <div v-if="game.gamedigType" class="flex justify-between">
              <dt class="opacity-60 text-sm">GameDig Type</dt>
              <dd class="font-mono text-sm">{{ game.gamedigType }}</dd>
            </div>
            <div v-if="game.queryPort" class="flex justify-between">
              <dt class="opacity-60 text-sm">Query Port</dt>
              <dd class="font-mono text-sm">{{ game.queryPort }}</dd>
            </div>
          </dl>
        </div>

        <div class="bg-base-100 rounded-xl p-6 shadow">
          <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide mb-3">Executables</h3>
          <dl class="space-y-2">
            <div>
              <dt class="opacity-60 text-sm">Primary</dt>
              <dd class="font-mono text-sm mt-1">{{ game.executable || '—' }}</dd>
            </div>
            <div v-if="game.executables?.length">
              <dt class="opacity-60 text-sm mt-2">All</dt>
              <dd class="font-mono text-sm mt-1 space-y-1">
                <div v-for="exe in game.executables" :key="exe">{{ exe }}</div>
              </dd>
            </div>
          </dl>
        </div>
      </div>

      <LibraryFileAttachments
        v-if="game.id === route.params.id"
        :target="{ kind: 'game', id: game.id }"
        class="mb-6"
      />

      <!-- Run Scripts -->
      <div
        v-if="game.install || game.uninstall || game.play || game.join || game.stop || game.query"
        class="mb-6"
      >
        <div class="bg-base-100 rounded-xl p-6 shadow">
          <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide mb-3">Run Scripts</h3>
          <div class="space-y-3">
            <div v-for="tab in SCRIPT_TABS" :key="tab.key">
              <div v-if="game[tab.key]" class="border border-base-300 rounded-lg overflow-hidden">
                <div class="flex items-center justify-between px-4 py-2 bg-base-200 border-b border-base-300">
                  <span class="text-sm font-medium">{{ tab.label }}</span>
                  <span class="text-xs opacity-50">{{ tab.key }}.js</span>
                </div>
                <pre class="p-4 text-sm font-mono overflow-x-auto bg-base-100 max-h-64"><code>{{ game[tab.key] }}</code></pre>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Currently Playing -->
      <div v-if="activeSessions.length > 0" class="mb-6">
        <div class="bg-base-100 rounded-xl p-6 shadow">
          <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide mb-3">
            Currently Playing ({{ activeSessions.length }})
          </h3>
          <div class="flex flex-wrap gap-3">
            <div
              v-for="session in activeSessions"
              :key="session.id"
              class="flex items-center gap-2 bg-base-200 rounded-lg px-3 py-2"
            >
              <div class="w-8 h-8 rounded-lg overflow-hidden bg-base-300 flex-shrink-0">
                <img :src="avatarSrc(session)" :alt="session.userName || session.userEmail || 'Player'" class="w-full h-full object-cover" />
              </div>
              <div class="flex items-center gap-2">
                <span
                  v-if="session.gameIcon"
                  class="w-5 h-5 rounded overflow-hidden bg-base-300 flex-shrink-0"
                >
                  <img :src="session.gameIcon" :alt="session.gameName" class="w-full h-full object-cover" />
                </span>
                <span class="text-sm font-medium">{{ session.userName || session.userEmail }}</span>
                <span class="text-xs opacity-50 ml-2">{{ formatDuration(session) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Play / Stop + Admin Actions -->
      <div class="flex gap-2 mt-8 pt-6 border-t border-base-300">
        <template v-if="isAuthenticated">
          <button
            v-if="myActiveSession"
            class="btn btn-sm btn-outline"
            :disabled="actionLoading"
            @click="handleStop"
          >
            <span v-if="actionLoading" class="loading loading-spinner loading-xs"></span>
            Stop Playing
          </button>
          <button
            v-else
            class="btn btn-sm btn-primary"
            :disabled="actionLoading"
            @click="handlePlay"
          >
            <span v-if="actionLoading" class="loading loading-spinner loading-xs"></span>
            Play
          </button>
        </template>
        <template v-if="isAdmin">
          <button class="btn btn-sm btn-outline" :disabled="exporting" @click="handleExport">
            <span v-if="exporting" class="loading loading-spinner loading-xs"></span>
            Export
          </button>
          <router-link :to="`/games/${game.id}/edit`" class="btn btn-sm">Edit</router-link>
          <button class="btn btn-sm btn-outline btn-error" @click="openDeleteModal">Delete</button>
        </template>
      </div>

      <!-- Keys section (only for key-requiring games) -->
      <GameKeys v-if="game.needsKey" :key="game.id" :game-id="game.id" />
    </template>

    <div v-else class="text-center py-12 opacity-60">
      Game not found.
    </div>
  </PageLayout>

  <!-- Delete confirmation modal -->
  <div v-if="showDeleteModal" class="modal modal-open">
    <div class="modal-box">
      <h3 class="font-bold text-lg">Delete Game</h3>
      <p class="py-4">Are you sure you want to delete <strong>{{ game?.name }}</strong>? This action cannot be undone.</p>
      <div class="modal-action">
        <button class="btn btn-ghost" @click="showDeleteModal = false" :disabled="deleting">Cancel</button>
        <button class="btn btn-error" @click="handleDelete" :disabled="deleting">
          <span v-if="deleting" class="loading loading-spinner loading-sm"></span>
          Delete
        </button>
      </div>
    </div>
  </div>
</template>
