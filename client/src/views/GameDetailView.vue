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
import RunScriptPreviews from '../components/RunScriptPreviews.vue';
import GameRepositoryUpgrade from '../components/GameRepositoryUpgrade.vue';
import type { PlaySession } from '../api/play-sessions';
import { getAvatarUrl } from '../api/avatars';
import { getAuthConfig } from '../api/auth';
import type { Game } from '../api/games';

const route = useRoute();
const router = useRouter();
const store = useGamesStore();
const authStore = useAuthStore();
const sessionsStore = usePlaySessionsStore();
const loadedGame = ref<Game | null>(null);
const loading = ref(false);
const error = ref('');
const launcherServerId = ref<string | null>(null);
const id = computed(() => String(route.params.id ?? ''));
const game = computed(() => loadedGame.value?.id === id.value ? loadedGame.value : null);
const { user } = storeToRefs(authStore);
const gameSessions = computed(() => game.value
  ? sessionsStore.gameSessions.filter((session) => session.gameId === game.value!.id) : []);

const isAdmin = computed(() => user.value?.role === 'admin');
const isAuthenticated = computed(() => !!user.value);
const isImported = computed(() => game.value?.sourceRepoId != null);
const playUrl = computed(() => game.value && launcherServerId.value
  ? `lannexus://play?${new URLSearchParams({ game: game.value.id, server: launcherServerId.value })}`
  : null);
type DetailTab = 'overview' | 'configuration' | 'files' | 'scripts' | 'management';
const validTabs: DetailTab[] = ['overview', 'configuration', 'files', 'scripts', 'management'];
const requestedTab = route.query.tab as DetailTab;
const activeTab = ref<DetailTab>(validTabs.includes(requestedTab) && (requestedTab !== 'management' || isAdmin.value) ? requestedTab : 'overview');

let generation = 0;
const showDeleteModal = ref(false);
const showTakeOverModal = ref(false);
const takingOver = ref(false);
const deleting = ref(false);
const actionLoading = ref(false);
const exporting = ref(false);
const now = ref(Date.now());
const attachmentsRevision = ref(0);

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

const hasScripts = computed(() => {
  if (!game.value) return false;
  const scripts = [game.value.install, game.value.uninstall, game.value.prePlay, game.value.play, game.value.join, game.value.stop, game.value.query];
  const workspaces = [game.value.installBlockly, game.value.uninstallBlockly, game.value.prePlayBlockly, game.value.playBlockly, game.value.joinBlockly, game.value.stopBlockly, game.value.queryBlockly];
  return scripts.some((script) => Boolean(script?.trim())) || workspaces.some((workspace) => {
    const blocks = workspace?.blocks as { blocks?: unknown[] } | undefined;
    return Array.isArray(blocks?.blocks) && blocks.blocks.length > 0;
  });
});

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

async function refreshAfterUpgrade() {
  const targetId = id.value;
  const request = generation;
  attachmentsRevision.value++;
  try {
    const result = await store.fetchGame(targetId);
    if (request === generation && result?.id === targetId) loadedGame.value = result;
  } catch {
    if (request === generation) error.value = 'Upgrade completed, but the game could not be refreshed.';
  }
}

async function handleTakeOver() {
  if (!isAdmin.value || !game.value || !isImported.value || takingOver.value) return;
  const targetId = game.value.id;
  const request = generation;
  takingOver.value = true;
  error.value = '';
  try {
    const result = await store.takeOverGame(targetId);
    if (request === generation) {
      loadedGame.value = result;
      showTakeOverModal.value = false;
    }
  } catch {
    if (request === generation) error.value = 'Failed to convert game. Refresh the page before retrying.';
  } finally {
    if (request === generation) takingOver.value = false;
  }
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
  activeTab.value = 'overview';
  loadedGame.value = null;
  error.value = '';
  showDeleteModal.value = false;
  showTakeOverModal.value = false;
  takingOver.value = false;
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

watch(isAdmin, (admin) => {
  if (!admin && activeTab.value === 'management') activeTab.value = 'overview';
});

watch(isImported, (imported) => {
  if (imported && ['configuration', 'files', 'scripts'].includes(activeTab.value)) activeTab.value = 'overview';
});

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
  void getAuthConfig().then((config) => {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(config.serverId)) {
      launcherServerId.value = config.serverId;
    }
  }).catch(() => undefined);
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

      <div v-if="game.heroImage || game.headerImage || game.logo" class="mb-4 -mt-2 relative h-48 overflow-hidden rounded-lg bg-base-300 sm:h-64">
        <img
          v-if="game.heroImage || game.headerImage"
          :src="game.heroImage || game.headerImage!"
          :alt="game.name"
          class="absolute inset-0 w-full h-full object-cover"
        />
        <div v-if="game.logo" class="absolute inset-y-0 left-0 flex items-center px-6 sm:px-8">
          <img :src="game.logo" :alt="`${game.name} logo`" class="max-h-32 max-w-[min(70vw,24rem)] object-contain drop-shadow-lg sm:max-h-40" />
        </div>
      </div>

      <div class="mb-4 rounded-lg bg-base-100 p-5 shadow sm:p-6">
        <div class="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div class="min-w-0 flex-1">
            <h1 class="break-words text-2xl font-bold sm:text-3xl">{{ game.name }}</h1>
            <div class="mt-3 flex flex-wrap gap-2">
              <span class="badge" :class="game.status === 'Published' ? 'badge-success' : 'badge-ghost'">{{ game.status }}</span>
              <span v-if="game.type" class="badge badge-outline">{{ game.type }}</span>
              <span v-if="game.needsKey" class="badge badge-warning">Key required</span>
            </div>
          </div>
          <section class="border-t border-base-300 pt-4 lg:shrink-0 lg:border-t-0 lg:pt-0" aria-label="Game controls">
            <div class="flex flex-wrap gap-2 lg:justify-end">
              <template v-if="isAuthenticated">
                <a v-if="playUrl" class="btn btn-primary" :href="playUrl">Play</a>
                <button v-else class="btn btn-primary" disabled title="Launcher unavailable: server identity could not be loaded">Play</button>
                <button v-if="myActiveSession" class="btn btn-outline" :disabled="actionLoading" @click="handleStop">
                  <span v-if="actionLoading" class="loading loading-spinner loading-xs"></span>
                  Stop Playing
                </button>
              </template>
              <router-link v-else to="/login" class="btn btn-primary">Log in to play</router-link>
            </div>
          </section>
        </div>
      </div>

      <div class="tabs tabs-box w-full overflow-x-auto bg-base-300 mb-4">
        <input id="game-tab-overview" v-model="activeTab" type="radio" name="game-detail-tabs" value="overview" autocomplete="off" class="tab" aria-label="Overview" />
        <div id="game-panel-overview" role="tabpanel" aria-labelledby="game-tab-overview" class="tab-content border-base-300 bg-base-100 p-4 sm:p-6">
          <div class="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <section class="min-w-0" aria-labelledby="game-description-heading">
              <h2 id="game-description-heading" class="mb-2 text-sm font-semibold uppercase text-base-content/60">Description</h2>
              <p class="whitespace-pre-line break-words text-base-content/80">{{ game.description || 'No description provided.' }}</p>
            </section>
            <img v-if="game.imageCard" :src="game.imageCard" :alt="`${game.name} card`" class="w-full max-w-72 rounded-lg object-cover lg:justify-self-end" />
          </div>

          <section v-if="activeSessions.length" class="mt-6 border-t border-base-300 pt-5" aria-labelledby="active-players-heading">
            <h2 id="active-players-heading" class="mb-3 text-sm font-semibold uppercase text-base-content/60">Currently Playing ({{ activeSessions.length }})</h2>
            <div class="flex flex-wrap gap-3">
              <div v-for="session in activeSessions" :key="session.id" class="flex min-w-0 items-center gap-2 rounded-lg bg-base-200 px-3 py-2">
                <div class="size-8 shrink-0 overflow-hidden rounded-lg bg-base-300">
                  <img :src="avatarSrc(session)" :alt="session.userName || session.userEmail || 'Player'" class="size-full object-cover" />
                </div>
                <span class="truncate text-sm font-medium">{{ session.userName || session.userEmail }}</span>
                <span class="shrink-0 text-xs text-base-content/60">{{ formatDuration(session) }}</span>
              </div>
            </div>
          </section>
          <GameKeys v-if="isImported && game.needsKey" :key="game.id" :game-id="game.id" class="mt-6" />
        </div>

        <input v-if="!isImported" id="game-tab-configuration" v-model="activeTab" type="radio" name="game-detail-tabs" value="configuration" autocomplete="off" class="tab" aria-label="Configuration" />
        <div v-if="!isImported" id="game-panel-configuration" role="tabpanel" aria-labelledby="game-tab-configuration" class="tab-content border-base-300 bg-base-100 p-4 sm:p-6">
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
            <section class="min-w-0" aria-labelledby="game-details-heading">
              <h2 id="game-details-heading" class="mb-3 text-lg font-semibold">Details</h2>
              <dl class="space-y-2">
                <div class="flex justify-between gap-4"><dt class="text-sm text-base-content/60">Type</dt><dd class="text-right text-sm font-medium">{{ game.type || '—' }}</dd></div>
                <div class="flex justify-between gap-4"><dt class="text-sm text-base-content/60">Status</dt><dd><span class="badge" :class="game.status === 'Published' ? 'badge-success' : 'badge-ghost'">{{ game.status }}</span></dd></div>
                <div class="flex justify-between gap-4"><dt class="text-sm text-base-content/60">Key Required</dt><dd><span v-if="game.needsKey" class="badge badge-warning">Yes</span><span v-else class="text-sm text-base-content/60">No</span></dd></div>
                <div v-if="game.gamedigType" class="flex justify-between gap-4"><dt class="text-sm text-base-content/60">GameDig Type</dt><dd class="font-mono text-sm">{{ game.gamedigType }}</dd></div>
                <div v-if="game.queryPort" class="flex justify-between gap-4"><dt class="text-sm text-base-content/60">Query Port</dt><dd class="font-mono text-sm">{{ game.queryPort }}</dd></div>
              </dl>
            </section>
            <section class="min-w-0" aria-labelledby="game-executables-heading">
              <h2 id="game-executables-heading" class="mb-3 text-lg font-semibold">Executables</h2>
              <dl class="space-y-2">
                <div><dt class="text-sm text-base-content/60">Primary</dt><dd class="mt-1 break-all font-mono text-sm">{{ game.executable || '—' }}</dd></div>
                <div v-if="game.executables?.length"><dt class="mt-2 text-sm text-base-content/60">All</dt><dd class="mt-1 space-y-1 break-all font-mono text-sm"><div v-for="exe in game.executables" :key="exe">{{ exe }}</div></dd></div>
              </dl>
            </section>
          </div>

          <section v-if="game.rawgId || game.igdbId || game.steamGridDbId || game.steamAppId" class="mt-4 border-t border-base-300 pt-4" aria-labelledby="external-ids-heading">
            <h2 id="external-ids-heading" class="mb-2 text-lg font-semibold">External IDs</h2>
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
          </section>
          <GameKeys v-if="game.needsKey" :key="game.id" :game-id="game.id" class="mt-4" />
        </div>

        <input v-if="!isImported" id="game-tab-files" v-model="activeTab" type="radio" name="game-detail-tabs" value="files" autocomplete="off" class="tab" aria-label="Files" />
        <div v-if="!isImported" id="game-panel-files" role="tabpanel" aria-labelledby="game-tab-files" class="tab-content border-base-300 bg-base-100 p-4 sm:p-6">
          <section v-if="game.archive" class="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-base-300 pb-5" aria-labelledby="game-archive-heading">
            <div><h2 id="game-archive-heading" class="font-semibold">Game archive</h2><p class="text-sm text-base-content/60">Download the game package.</p></div>
            <a :href="game.archive" target="_blank" rel="noopener" class="btn btn-outline">Download archive</a>
          </section>
          <LibraryFileAttachments v-if="game.id === route.params.id" :key="`${game.id}:${attachmentsRevision}`" :target="{ kind: 'game', id: game.id }" flat />
        </div>

        <input v-if="!isImported" id="game-tab-scripts" v-model="activeTab" type="radio" name="game-detail-tabs" value="scripts" autocomplete="off" class="tab" aria-label="Scripts" />
        <div v-if="!isImported" id="game-panel-scripts" role="tabpanel" aria-labelledby="game-tab-scripts" class="tab-content border-base-300 bg-base-100 p-4 sm:p-6">
          <RunScriptPreviews :key="game.id" :record="game" include-join />
          <p v-if="!hasScripts" class="text-sm text-base-content/60">No run scripts or Blockly workspaces are configured for this game.</p>
        </div>

        <input v-if="isAdmin" id="game-tab-management" v-model="activeTab" type="radio" name="game-detail-tabs" value="management" autocomplete="off" class="tab" aria-label="Management" />
        <div v-if="isAdmin" id="game-panel-management" role="tabpanel" aria-labelledby="game-tab-management" class="tab-content border-base-300 bg-base-100 p-4 sm:p-6">
          <GameRepositoryUpgrade :key="game.id" :game-id="game.id" :game-name="game.name" @changed="refreshAfterUpgrade" />
          <section v-if="isImported" class="mt-6 border-t border-base-300 pt-6" aria-labelledby="game-take-over-heading">
            <h2 id="game-take-over-heading" class="text-lg font-semibold">Make this game your own</h2>
            <button class="btn btn-outline mt-4" @click="showTakeOverModal = true">Convert to local game</button>
          </section>
          <section v-if="!isImported" class="mt-6 border-t border-base-300 pt-6" aria-labelledby="game-management-heading">
            <h2 id="game-management-heading" class="text-lg font-semibold">Game management</h2>
            <div class="mt-4 flex flex-wrap gap-2">
              <router-link :to="`/games/${game.id}/edit`" class="btn btn-outline">Edit game</router-link>
              <button class="btn btn-outline" :disabled="exporting" @click="handleExport">
                <span v-if="exporting" class="loading loading-spinner loading-xs"></span>
                Export game
              </button>
            </div>
          </section>
          <section class="mt-6 rounded-lg border border-error/50 p-4" aria-labelledby="game-danger-heading">
            <h2 id="game-danger-heading" class="font-semibold text-error">Danger zone</h2>
            <p class="mb-4 mt-2 text-sm text-base-content/70">Deleting removes this game and its associated records. This action cannot be undone.</p>
            <button class="btn btn-sm btn-error btn-outline" :disabled="deleting" @click="openDeleteModal">Delete game</button>
          </section>
        </div>
      </div>
    </template>

    <div v-else class="text-center py-12 opacity-60">
      Game not found.
    </div>
  </PageLayout>

  <div v-if="showTakeOverModal && isAdmin && isImported" class="modal modal-open" role="dialog" aria-modal="true" aria-labelledby="game-take-over-title">
    <div class="modal-box">
      <h3 id="game-take-over-title" class="font-bold text-lg">Convert to local game</h3>
      <p class="py-4">Make <strong>{{ game?.name }}</strong> a local game? Its imported badge and repository tracking will be removed, and repository upgrades will no longer be available. Its existing files, scripts, and settings will remain editable.</p>
      <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
      <div class="modal-action">
        <button class="btn btn-ghost" :disabled="takingOver" @click="showTakeOverModal = false">Cancel</button>
        <button class="btn btn-primary" :disabled="takingOver" @click="handleTakeOver">
          <span v-if="takingOver" class="loading loading-spinner loading-sm"></span>
          Convert to local game
        </button>
      </div>
    </div>
  </div>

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
