<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { Copy, Download, RefreshCw, FileDown, Pencil, CopyPlus, LogIn } from 'lucide-vue-next';
import { useServersStore } from '../stores/servers';
import { useAuthStore } from '../stores/auth';
import { useToastsStore } from '../stores/toasts';
import { cloneServer, type ServerDetail } from '../api/servers';
import { listAgents, type Agent } from '../api/agents';
import { getAvatarUrl } from '../api/avatars';
import { getGameSessions, type PlaySession } from '../api/play-sessions';
import { getAuthConfig } from '../api/auth';
import { serverJoinUrl } from '../utils/launcher-join';
import { formatBytes } from '../utils/format';
import { resolveConfigFields } from '../utils/server-config';
import PageLayout from '../components/PageLayout.vue';
import ServerConfiguration from '../components/ServerConfiguration.vue';
import LibraryFileAttachments from '../components/LibraryFileAttachments.vue';
import type { LibraryFileAttachment } from '../api/library-files';
import RunScriptPreviews from '../components/RunScriptPreviews.vue';
import ServerLogs from '../components/ServerLogs.vue';
import RconConsole from '../components/RconConsole.vue';
import RconSettings from '../components/RconSettings.vue';

const attachedLibraryFiles = ref<LibraryFileAttachment[]>([]);

const route = useRoute();
const router = useRouter();
const store = useServersStore();
const auth = useAuthStore();
const toasts = useToastsStore();
const isAdmin = computed(() => auth.user?.role === 'admin');
const showStaffDetails = computed(() => isAdmin.value || auth.user?.role === 'moderator');
const isImported = computed(() => store.current?.sourceRepoId != null);
type DetailTab = 'overview' | 'configuration' | 'files' | 'console' | 'diagnostics' | 'management';
const activeTab = ref<DetailTab>(route.name === 'server-config-edit' ? 'configuration' : route.query.tab === 'files' ? 'files' : 'overview');
const rconConsole = ref<InstanceType<typeof RconConsole> | null>(null);
const detailTabs = computed<{ key: DetailTab; label: string }[]>(() => [
  { key: 'overview', label: 'Overview' },
  { key: 'configuration', label: 'Configuration' },
  ...(!isImported.value ? [{ key: 'files' as const, label: 'Files' }] : []),
  { key: 'console', label: 'Console' },
  ...(isAdmin.value ? [{ key: 'management' as const, label: 'Management' }] : []),
  ...(isAdmin.value && !isImported.value ? [{ key: 'diagnostics' as const, label: 'Diagnostics' }] : []),
]);

async function configureRcon() {
  if (!isAdmin.value || server.value?.id !== parseId()) return;
  const id = server.value.id;
  activeTab.value = 'configuration';
  await nextTick();
  if (isAdmin.value && server.value?.id === id && parseId() === id) {
    document.getElementById('rcon-settings-title')?.focus();
  }
}

function rconSettingsChanged(id: number) {
  if (isAdmin.value && server.value?.id === id && parseId() === id) void rconConsole.value?.refresh();
}

watch(isAdmin, (admin) => {
  if (!admin && (activeTab.value === 'diagnostics' || activeTab.value === 'management')) activeTab.value = 'overview';
});
watch(isImported, (imported) => {
  if (imported && ['files', 'diagnostics'].includes(activeTab.value)) activeTab.value = 'overview';
}, { immediate: true });
const { current: server, loading, configs, liveStatus } = storeToRefs(store);
const launcherServerId = ref<string | null>(null);
const joinUrl = computed(() => serverJoinUrl(server.value, parseId(), launcherServerId.value, !!auth.user));
const gamedigType = computed(() => server.value?.gamedigType ?? server.value?.game?.gamedigType);

// One players value: the live query wins over the stored heartbeat counts.
const playersDisplay = computed(() => {
  if (liveStatus.value) return `${liveStatus.value.playerCount}/${liveStatus.value.maxPlayers}`;
  const current = server.value?.currentPlayers;
  const max = server.value?.maxPlayers;
  if (current == null && max == null) return '-';
  return `${current ?? '-'}/${max ?? '-'}`;
});

// Best-effort profile avatars: match live player names to active play sessions
// for this game; everyone else gets a deterministic generated avatar.
const playerSessions = ref<PlaySession[]>([]);
const livePlayerNames = computed(() => (liveStatus.value?.players ?? []).map((player) => player.name).join('\u0000'));

watch([livePlayerNames, () => server.value?.gameId], async ([names, gameId]) => {
  if (!isAdmin.value || !names || !gameId) {
    playerSessions.value = [];
    return;
  }
  const id = server.value?.id;
  try {
    const sessions = await getGameSessions(gameId, true);
    if (server.value?.id === id && livePlayerNames.value === names) playerSessions.value = sessions;
  } catch {
    // Avatars fall back to generated seeds when sessions are unavailable.
  }
});

function playerAvatar(name: string): string {
  const match = playerSessions.value.find((session) => session.userName?.toLowerCase() === name.toLowerCase());
  return getAvatarUrl(match?.avatarOptions || { seed: name || 'player' }, 'svg');
}

const connectAddress = computed(() => {
  const current = server.value;
  if (!current?.agent || current.agent.id !== current.agentId) return '';

  const gamePort = current.game?.id === current.gameId ? current.game?.queryPort : null;
  const port = current.serverPort ?? gamePort;
  const ip = current.agent.ip;
  if (!ip || !port) return '';

  const host = ip.includes(':') && !ip.startsWith('[') ? `[${ip}]` : ip;
  return `${host}:${port}`;
});
const addressInput = ref<HTMLInputElement | null>(null);
const copyMessage = ref('');

watch([connectAddress, () => server.value?.id], () => { copyMessage.value = ''; });

async function copyAddress() {
  const input = addressInput.value;
  if (!input) return;
  const address = input.value;

  let copied = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(address);
      copied = true;
    } catch {
      // Use the selection fallback when clipboard access is denied.
    }
  }
  if (addressInput.value !== input || input.value !== address) return;

  if (!copied) {
    // The Clipboard API is unavailable on ordinary HTTP LAN addresses.
    input.focus();
    input.select();
    try {
      copied = document.execCommand('copy');
    } catch {
      // Leave the address selected so it can still be copied manually.
    }
  }
  copyMessage.value = copied ? 'Address copied.' : 'Copy the selected address manually.';
}

const error = ref('');
const statusError = ref('');
const statusLoading = ref(false);
const deleting = ref(false);
const exporting = ref(false);
const cloning = ref(false);
const showConvertModal = ref(false);
const converting = ref(false);
const lifecycleLoading = ref(false);
const agentEditor = ref<{
  currentId: number | null;
  selectedId: number | null;
  agents: Agent[];
  loading: boolean;
  loaded: boolean;
  saving: boolean;
  error: string;
} | null>(null);

watch(error, (message) => {
  if (message) toasts.error(message);
});
watch(statusError, (message) => {
  if (message) toasts.error(message);
});
watch(() => agentEditor.value?.error ?? '', (message) => {
  if (message) toasts.error(message);
});

const canChangeAgent = computed(() => {
  const current = server.value;
  return !!current && current.status === 'stopped' && current.pid == null &&
    current.installStatus !== 'installing' && !lifecycleLoading.value;
});
const agentChanged = computed(() => agentEditor.value !== null &&
  agentEditor.value.currentId !== server.value?.agentId);

async function editAgent() {
  const current = server.value;
  if (!isAdmin.value || !current || current.id !== parseId() || !canChangeAgent.value || agentEditor.value) return;
  const editor = reactive({
    currentId: current.agentId, selectedId: current.agentId, agents: [] as Agent[],
    loading: true, loaded: false, saving: false, error: '',
  });
  agentEditor.value = editor;
  try {
    let page = 1;
    let totalPages: number;
    do {
      const result = await listAgents({ page, perPage: 100 });
      if (agentEditor.value !== editor) return;
      editor.agents.push(...result.items);
      totalPages = result.meta.totalPages;
      page++;
    } while (page <= totalPages);
    editor.loaded = true;
  } catch {
    editor.error = 'Failed to load agents. Close and try again.';
  } finally {
    editor.loading = false;
  }
}

async function saveAgent() {
  const current = server.value;
  const editor = agentEditor.value;
  if (!isAdmin.value || !current || current.id !== parseId() || !canChangeAgent.value || !editor ||
      !editor.loaded || editor.saving || agentChanged.value || editor.selectedId === current.agentId) return;
  editor.error = '';
  editor.saving = true;
  try {
    await store.updateServer(current.id, { agentId: editor.selectedId });
    if (agentEditor.value === editor) agentEditor.value = null;
  } catch (e: any) {
    editor.error = e?.response?.data?.message || 'Failed to change the assigned agent.';
  } finally {
    editor.saving = false;
  }
}

const lifecycleControls = computed(() => {
  const current = server.value;
  if (lifecycleLoading.value || agentEditor.value?.saving || !current?.agentId) {
    return { start: false, stop: false, restart: false, installation: false, reinstall: false };
  }
  const stopped = current.status === 'stopped' && current.pid == null;
  const installed = current.isInstalled && current.installStatus === 'idle';
  const installation = stopped && current.installStatus !== 'installing';
  return {
    start: installed && stopped,
    stop: installed && (current.status === 'starting' || current.status === 'running'),
    restart: installed && current.status === 'running',
    installation,
    reinstall: installation && current.isInstalled,
  };
});

const scriptConfigFiles = computed(() => configs.value.map(({ name, url }) => ({ name, url })));
const scriptConfigFields = computed(() => server.value
  ? resolveConfigFields(server.value.serverConfigFields, server.value.serverConfig)
  : []);

function parseId(): number | null {
  const id = Number(route.params.id);
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function loadServer() {
  const id = parseId();
  if (id === null) {
    error.value = 'Invalid server id.';
    return;
  }
  await store.fetchServer(id);
  if (!store.current) error.value = 'Server not found.';
}

function formatDateTime(dateStr: string | null): string {
  if (!dateStr) return 'Never';
  return new Date(dateStr).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusLabel(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'running':
      return 'badge-success';
    case 'starting':
      return 'badge-warning';
    case 'stopping':
      return 'badge-info';
    default:
      return 'badge-ghost';
  }
}

function installBadge(server: ServerDetail): { label: string; class: string } {
  if (server.isInstalled) return { label: 'Installed', class: 'badge-success' };
  switch (server.installStatus) {
    case 'installing':
      return { label: 'Installation in progress', class: 'badge-warning' };
    case 'failed':
      return { label: 'Failed', class: 'badge-error' };
    default:
      return { label: 'Idle', class: 'badge-ghost' };
  }
}

async function queryStatus() {
  if (!isAdmin.value) return;
  if (!gamedigType.value) return;
  const id = parseId();
  if (id === null) return;

  const agentId = server.value?.agentId;
  statusLoading.value = true;
  statusError.value = '';
  try {
    await store.fetchLiveStatus(id);
  } catch (e: any) {
    if (server.value?.id === id && server.value.agentId === agentId) {
      statusError.value = e?.response?.data?.message || 'Failed to query server status.';
    }
  } finally {
    statusLoading.value = false;
  }
}

// Live status auto-refresh. The API caches GameDig queries for 10 seconds,
// so polling at the same cadence keeps Overview current without extra probes.
const LIVE_STATUS_REFRESH_MS = 10_000;
const pageVisible = ref(document.visibilityState !== 'hidden');
let liveStatusTimer: ReturnType<typeof setInterval> | null = null;

const canAutoQueryStatus = computed(() =>
  isAdmin.value && !!gamedigType.value && !!server.value?.agent?.ip &&
  server.value?.id === parseId() && server.value?.status === 'running');

const liveStatusPolling = computed(() =>
  activeTab.value === 'overview' && pageVisible.value && canAutoQueryStatus.value);

function stopLiveStatusPolling() {
  if (liveStatusTimer !== null) {
    clearInterval(liveStatusTimer);
    liveStatusTimer = null;
  }
}

watch(liveStatusPolling, (active) => {
  stopLiveStatusPolling();
  if (!active) return;
  if (!statusLoading.value) void queryStatus();
  liveStatusTimer = setInterval(() => {
    if (!statusLoading.value) void queryStatus();
  }, LIVE_STATUS_REFRESH_MS);
}, { immediate: true });

// A stopped server cannot answer queries; drop stale live data.
watch(() => server.value?.status, (status, previous) => {
  if (status === 'stopped' && previous !== undefined && previous !== 'stopped') {
    store.invalidateLiveStatus();
    statusError.value = '';
  }
});

function onVisibilityChange() {
  pageVisible.value = document.visibilityState !== 'hidden';
}

async function runLifecycle(action: 'install' | 'uninstall' | 'reinstall' | 'start' | 'stop' | 'restart') {
  if (!showStaffDetails.value || agentEditor.value?.saving) return;
  const id = parseId();
  if (id === null) return;

  if (action === 'uninstall' && !confirm(`Uninstall "${server.value?.name}"? This removes the server files from the agent.`)) return;
  if (action === 'reinstall' && !confirm(`Reinstall "${server.value?.name}"? This removes the existing server files and installs a fresh copy.`)) return;

  lifecycleLoading.value = true;
  error.value = '';
  try {
    if (action === 'install') await store.installServer(id);
    else if (action === 'uninstall') await store.uninstallServer(id);
    else if (action === 'reinstall') await store.reinstallServer(id);
    else if (action === 'start') await store.startServer(id);
    else if (action === 'restart') await store.restartServer(id);
    else await store.stopServer(id);
  } catch (e: any) {
    error.value = e?.response?.data?.message || `Failed to ${action} the server.`;
  } finally {
    lifecycleLoading.value = false;
  }
}

async function handleDelete() {
  if (!isAdmin.value) return;
  if (!server.value) return;
  if (!confirm(`Delete server "${server.value.name}"? This cannot be undone.`)) return;

  deleting.value = true;
  error.value = '';
  try {
    await store.deleteServer(server.value.id);
    router.push('/servers');
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to delete server.';
  } finally {
    deleting.value = false;
  }
}

async function handleExport() {
  if (!isAdmin.value) return;
  if (!server.value) return;

  exporting.value = true;
  error.value = '';
  try {
    await store.exportServer(server.value.id);
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to export server.';
  } finally {
    exporting.value = false;
  }
}

async function handleClone() {
  const id = parseId();
  if (!isAdmin.value || id === null || server.value?.id !== id || cloning.value) return;
  const sourceRoute = router.currentRoute.value;
  cloning.value = true;
  error.value = '';
  try {
    const copy = await cloneServer(id);
    if (router.currentRoute.value === sourceRoute) {
      await router.push({ name: 'server-edit', params: { id: copy.id } });
    }
  } catch (e: any) {
    if (router.currentRoute.value === sourceRoute) {
      error.value = e?.response?.data?.message || 'Failed to clone server.';
    }
  } finally {
    cloning.value = false;
  }
}

async function handleConvert() {
  const id = parseId();
  if (!isAdmin.value || id === null || server.value?.id !== id || !isImported.value || converting.value) return;
  converting.value = true;
  error.value = '';
  try {
    await store.convertServer(id);
    if (parseId() === id) showConvertModal.value = false;
  } catch {
    if (parseId() === id) error.value = 'Failed to convert server. Refresh the page before retrying.';
  } finally {
    if (parseId() === id) converting.value = false;
  }
}

onMounted(async () => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  void getAuthConfig().then((config) => {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(config.serverId)) {
      launcherServerId.value = config.serverId;
    }
  }).catch(() => undefined);
  await loadServer();
});

// Route reuse: navigating from one server to another does not remount this view.
watch(
  () => route.params.id,
  async (newId, oldId) => {
    if (newId === oldId) return;
    error.value = '';
    statusError.value = '';
    activeTab.value = 'overview';
    showConvertModal.value = false;
    converting.value = false;
    agentEditor.value = null;
    store.clearCurrent();
    await loadServer();
  },
);

onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  stopLiveStatusPolling();
  agentEditor.value = null;
  store.clearCurrent();
  store.clearConfigs();
});
</script>

<template>
  <div>
  <PageLayout :loading="loading">
    <div v-if="server" class="text-sm opacity-70 mb-4">
      <router-link to="/servers" class="link link-hover">Servers</router-link>
      <span v-if="showStaffDetails" class="mx-1">/</span>
      <span v-if="showStaffDetails">{{ server.name }}</span>
    </div>

    <div v-if="server && !showStaffDetails" class="card bg-base-100 shadow">
      <div class="card-body">
        <h1 class="text-3xl font-bold break-words">{{ server.name }}</h1>
        <a v-if="joinUrl" :href="joinUrl" class="btn btn-primary mt-3"><LogIn :size="16" aria-hidden="true" /> Join server</a>
        <p v-if="server.description" class="whitespace-pre-wrap break-words text-base-content/80">
          {{ server.description }}
        </p>

        <section class="border-t border-base-300 mt-4 pt-4" aria-labelledby="connect-heading">
          <h2 id="connect-heading" class="font-semibold">Connection information</h2>
          <template v-if="connectAddress">
            <p class="text-sm text-base-content/70 mt-1">Paste this address into your game's multiplayer screen.</p>
            <div class="flex flex-wrap gap-2 mt-3">
              <input
                ref="addressInput"
                :value="connectAddress"
                aria-label="Server address"
                class="input input-bordered font-mono w-full sm:w-80"
                readonly
                @focus="addressInput?.select()"
              />
              <button type="button" class="btn btn-primary" @click="copyAddress">
                <Copy :size="16" aria-hidden="true" />
                Copy address
              </button>
            </div>
            <p role="status" class="text-sm text-base-content/70 mt-2">{{ copyMessage }}</p>
          </template>
          <p v-else class="text-sm text-base-content/70 mt-1">Connection information is unavailable.</p>
        </section>
      </div>
    </div>

    <template v-else-if="server">
      <div class="bg-base-100 rounded-lg p-6 shadow mb-4">
        <div class="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div class="min-w-0 flex-1">
            <h1 class="text-3xl font-bold break-words">{{ server.name }}</h1>
            <div class="flex flex-wrap gap-2 mt-3">
              <span class="badge" :class="statusBadgeClass(server.status)">
                {{ statusLabel(server.status) }}
              </span>
              <span class="badge" :class="installBadge(server).class">
                {{ installBadge(server).label }}
              </span>
            </div>
          </div>
          <section class="border-t border-base-300 pt-4 lg:border-t-0 lg:pt-0 lg:shrink-0" aria-label="Server controls">
            <div class="flex flex-wrap gap-2 lg:justify-end" role="group" aria-label="Lifecycle controls">
              <a v-if="joinUrl" :href="joinUrl" class="btn btn-primary"><LogIn :size="16" aria-hidden="true" /> Join server</a>
              <button v-if="server.installStatus === 'installing'" class="btn btn-outline" disabled>Installing...</button>
              <button v-else-if="server.status === 'stopping'" class="btn btn-outline" disabled>Stopping...</button>
              <template v-else-if="server.status === 'running' || server.status === 'starting'">
                <button class="btn btn-error btn-outline" :disabled="!lifecycleControls.stop" @click="runLifecycle('stop')">Stop</button>
                <button v-if="server.status === 'running'" class="btn btn-warning btn-outline" :disabled="!lifecycleControls.restart" @click="runLifecycle('restart')">Restart</button>
              </template>
              <template v-else-if="server.isInstalled">
                <button class="btn btn-success" :disabled="!lifecycleControls.start" @click="runLifecycle('start')">Start</button>
                <button class="btn btn-error btn-outline" :disabled="!lifecycleControls.installation" @click="runLifecycle('uninstall')">Uninstall</button>
              </template>
              <button v-else class="btn btn-primary" :disabled="!lifecycleControls.installation" @click="runLifecycle('install')">
                <span v-if="lifecycleLoading" class="loading loading-spinner loading-xs"></span>
                Install
              </button>
            </div>
          </section>
        </div>
      </div>

      <div class="tabs tabs-box w-full overflow-x-auto bg-base-300 mb-4">
        <input
          id="server-tab-overview"
          v-model="activeTab"
          type="radio"
          name="server-detail-tabs"
          value="overview"
          autocomplete="off"
          class="tab"
          aria-label="Overview"
        />
        <div id="server-panel-overview" role="tabpanel" aria-labelledby="server-tab-overview" class="tab-content border-base-300 bg-base-100 p-6">
        <div class="mb-6">
        <!-- Live query feedback; the query values merge into the details grid below. -->
        <p v-if="isAdmin && gamedigType && !liveStatus && !statusLoading && server.status !== 'running'" class="text-sm opacity-50 mb-4">
          Live status refreshes automatically once the server is running.
        </p>

        <p v-if="server.description" class="text-sm opacity-70 mb-4 whitespace-pre-wrap break-words">
          {{ server.description }}
        </p>

        <!-- The linked game summary omits GameDig configuration, so null is unknown, not disabled. -->
        <p v-if="server.status === 'starting'" class="text-sm opacity-70 mb-4" role="status">
          <template v-if="server.gamedigType">
            Waiting for a game-server query response. A startup timeout requests a stop.
          </template>
          <template v-else>
            For GameDig-enabled servers, Starting waits for a game-server query response;
            a startup timeout requests a stop.
          </template>
        </p>
        <p v-else-if="server.status === 'running'" class="text-sm opacity-70 mb-4" role="status">
          <template v-if="server.gamedigType">
            Running was confirmed by a game-server query response.
          </template>
          <template v-else>
            For GameDig-enabled servers, Running follows a successful query response.
            Without GameDig, Running only means the process is alive; readiness is unverified.
          </template>
        </p>
        <p v-else-if="server.status === 'stopping'" class="text-sm opacity-70 mb-4" role="status">
          Stop requested. Waiting for the agent to confirm the process has stopped.
        </p>

        <dl class="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2">
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Game</dt>
            <dd class="font-medium text-sm">
              <router-link
                v-if="server.game"
                :to="`/games/${server.game.id}`"
                class="link link-hover"
              >
                {{ server.game.name }}
              </router-link>
              <span v-else>-</span>
            </dd>
          </div>
          <div v-if="isAdmin && gamedigType" class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Queried</dt>
            <dd class="font-medium text-sm flex items-center gap-2">
              {{ formatDateTime(liveStatus?.queriedAt ?? null) }}
              <button class="btn btn-xs btn-outline relative" :disabled="statusLoading" @click="queryStatus">
                <span class="inline-flex items-center gap-1" :class="{ invisible: statusLoading }">
                  <RefreshCw :size="12" />
                  Query Status
                </span>
                <span v-if="statusLoading" class="loading loading-spinner loading-xs absolute inset-0 m-auto" aria-label="Querying status"></span>
              </button>
            </dd>
          </div>
          <!-- Keeps Agent in the right column when the Queried row is hidden. -->
          <div v-else class="hidden md:block" aria-hidden="true"></div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Executable</dt>
            <dd class="font-mono text-sm">{{ server.executable || '-' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Agent</dt>
            <dd class="font-medium text-sm text-right">
              <template v-if="server.agent">
                <router-link
                  v-if="isAdmin"
                  :to="`/agents/${server.agent.id}`"
                  class="link link-hover"
                >
                  {{ server.agent.name }}
                </router-link>
                <span v-else>{{ server.agent.name }}</span>
                <span class="opacity-60 font-mono text-xs ml-2">
                  {{ server.agent.ip
                  }}<template v-if="server.agent.apiPort">:{{ server.agent.apiPort }}</template>
                </span>
              </template>
              <span v-else>Unassigned</span>
              <button
                v-if="isAdmin && !agentEditor"
                type="button"
                class="btn btn-xs btn-outline ml-2"
                :disabled="!canChangeAgent"
                @click="editAgent"
              >
                Change agent
              </button>
              <form v-if="isAdmin && agentEditor" class="mt-2 space-y-2" @submit.prevent="saveAgent">
                <div class="flex flex-wrap justify-end gap-2">
                  <select
                    v-model="agentEditor.selectedId"
                    class="select select-bordered select-sm max-w-full"
                    aria-label="Assigned agent"
                    :disabled="!agentEditor.loaded || agentEditor.saving || agentChanged || !canChangeAgent"
                  >
                    <option :value="null">Unassigned</option>
                    <option v-for="agent in agentEditor.agents" :key="agent.id" :value="agent.id">
                      {{ agent.name }} ({{ agent.status }})
                    </option>
                  </select>
                  <button
                    type="submit"
                    class="btn btn-sm btn-primary"
                    :disabled="!agentEditor.loaded || agentEditor.saving || agentChanged ||
                      !canChangeAgent || agentEditor.selectedId === server.agentId"
                  >
                    {{ agentEditor.saving ? 'Saving…' : 'Save' }}
                  </button>
                  <button type="button" class="btn btn-sm btn-ghost" :disabled="agentEditor.saving" @click="agentEditor = null">
                    Close
                  </button>
                </div>
                <p v-if="agentEditor.loading" role="status" class="text-xs">Loading agents…</p>
                <p v-else-if="server.isInstalled" class="text-xs font-normal opacity-70">
                  You’ll need to install on the new agent. Existing files stay on the current agent.
                </p>
              </form>
            </dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">SteamCMD App ID</dt>
            <dd class="font-mono text-sm">{{ server.steamAppId || '-' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">GameDig Type</dt>
            <dd class="font-mono text-sm">
              {{ gamedigType || 'Not configured' }}<template v-if="gamedigType && !server.gamedigType"> (from game)</template>
            </dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Query Port</dt>
            <dd class="font-mono text-sm">{{ server.queryPort ?? '-' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Server Port</dt>
            <dd class="font-mono text-sm">{{ server.serverPort ?? '-' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Players</dt>
            <dd class="font-medium text-sm">{{ playersDisplay }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">PID</dt>
            <dd class="font-mono text-sm">{{ server.pid ?? '-' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Start after install</dt>
            <dd class="font-medium text-sm">{{ server.autoStart ? 'Enabled' : 'Disabled' }}</dd>
          </div>
          <template v-if="gamedigType && liveStatus">
            <div class="flex justify-between gap-4">
              <dt class="opacity-60 text-sm">Map</dt>
              <dd class="font-medium text-sm">{{ liveStatus.map || '-' }}</dd>
            </div>
            <div class="flex justify-between gap-4">
              <dt class="opacity-60 text-sm">Ping</dt>
              <dd class="font-medium text-sm">{{ liveStatus.ping }} ms</dd>
            </div>
            <div class="flex justify-between gap-4">
              <dt class="opacity-60 text-sm">Version</dt>
              <dd class="font-medium text-sm">{{ liveStatus.version || '-' }}</dd>
            </div>
            <div class="flex justify-between gap-4">
              <dt class="opacity-60 text-sm">Password</dt>
              <dd class="font-medium text-sm">{{ liveStatus.password ? 'Yes' : 'No' }}</dd>
            </div>
            <div v-if="liveStatus.connect" class="flex justify-between gap-4">
              <dt class="opacity-60 text-sm">Connect</dt>
              <dd class="font-mono text-sm">{{ liveStatus.connect }}</dd>
            </div>
          </template>
        </dl>

        <div v-if="gamedigType && liveStatus && liveStatus.players.length" class="mt-4">
          <h3 class="text-xs font-semibold opacity-50 uppercase tracking-wide mb-2">
            Players
          </h3>
          <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
            <div
              v-for="(player, index) in liveStatus.players"
              :key="`${player.name}-${index}`"
              class="flex items-center gap-3 p-2 bg-base-200 rounded-lg min-w-0"
            >
              <div class="avatar shrink-0">
                <div class="w-9 h-9 rounded-lg overflow-hidden bg-base-300">
                  <img :src="playerAvatar(player.name)" :alt="player.name || 'Player'" loading="lazy" class="w-full h-full object-cover" />
                </div>
              </div>
              <div class="min-w-0">
                <p class="text-sm font-medium truncate">{{ player.name || 'Unknown' }}</p>
                <p v-if="player.score != null" class="text-xs opacity-60">Score: {{ player.score }}</p>
              </div>
            </div>
          </div>
        </div>
      </div>
      </div>

      <input
        id="server-tab-configuration"
        v-model="activeTab"
        type="radio"
        name="server-detail-tabs"
        value="configuration"
        autocomplete="off"
        class="tab"
        aria-label="Configuration"
      />
      <div id="server-panel-configuration" role="tabpanel" aria-labelledby="server-tab-configuration" class="tab-content border-base-300 bg-base-100 p-6">

      <ServerConfiguration
        :key="server.id"
        :server="server"
        :attached-library-files="attachedLibraryFiles"
        :can-use-restricted-library-files="isAdmin"
      />
      <section class="mb-6 border-t border-base-300 pt-6">
        <div class="space-y-4">
          <h2 class="text-lg font-semibold">Configs</h2>
          <p class="text-sm opacity-60">
            Configuration files available to the server scripts.
          </p>

          <div v-if="configs.length" class="flex flex-col gap-2 mt-2">
            <div
              v-for="config in configs"
              :key="config.id"
              class="flex flex-wrap items-center gap-3 p-3 bg-base-200 rounded-lg"
            >
              <div class="min-w-0 flex-1">
                <p class="text-sm font-medium break-words">{{ config.name }}</p>
                <p v-if="config.description" class="text-xs opacity-60 whitespace-pre-wrap break-words">
                  {{ config.description }}
                </p>
                <p class="text-xs opacity-50 font-mono truncate">
                  {{ config.filename }} · {{ formatBytes(config.size ?? 0) }}
                </p>
              </div>
              <a
                v-if="isAdmin"
                :href="config.url"
                target="_blank"
                rel="noopener"
                class="btn btn-sm btn-outline"
              >
                <Download :size="16" />
                Download
              </a>
              <router-link
                :to="{ name: 'server-config-edit', params: { id: server.id, configId: config.id } }"
                class="btn btn-sm btn-outline"
                :aria-label="`Edit contents of ${config.name}`"
              >
                Edit
              </router-link>
            </div>
          </div>
          <p v-else class="text-sm opacity-50 mt-2">No configs uploaded.</p>

          <router-link v-if="isAdmin && !isImported" :to="`/servers/${server.id}/edit#config-files-title`" class="btn btn-sm btn-outline self-start mt-3">
            Manage config files
          </router-link>
        </div>
      </section>
      <RconSettings v-if="isAdmin && server.id === parseId()" :key="server.id" :server-id="server.id" @changed="rconSettingsChanged" />
      <section v-if="server.isInstalled" class="mt-6 border-t border-base-300 pt-6" aria-labelledby="server-maintenance-heading">
        <h2 id="server-maintenance-heading" class="text-lg font-semibold mb-4">Maintenance</h2>
        <button class="btn btn-sm btn-warning btn-outline" :disabled="!lifecycleControls.reinstall" @click="runLifecycle('reinstall')">Reinstall</button>
      </section>
      </div>

      <input id="server-tab-management" v-if="isAdmin" v-model="activeTab" type="radio" name="server-detail-tabs" value="management" autocomplete="off" class="tab" aria-label="Management" />
      <div v-if="isAdmin" id="server-panel-management" role="tabpanel" aria-labelledby="server-tab-management" class="tab-content border-base-300 bg-base-100 p-6">
        <section v-if="isImported" class="mb-6" aria-labelledby="server-convert-heading">
          <h2 id="server-convert-heading" class="text-lg font-semibold">Make this server your own</h2>
          <button class="btn btn-outline mt-4" @click="showConvertModal = true">Convert to local server</button>
        </section>
        <section v-else class="mb-6" aria-labelledby="server-management-heading">
          <h2 id="server-management-heading" class="text-lg font-semibold">Server management</h2>
          <p class="mt-1 text-sm text-base-content/60">Create copies, update settings, or download a portable server export.</p>
          <div class="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <router-link :to="`/servers/${server.id}/edit`" class="group flex min-h-28 flex-col items-start gap-3 rounded-box border border-base-300 bg-base-200/40 p-4 transition-colors hover:border-primary/40 hover:bg-base-200">
              <span class="grid size-9 place-items-center rounded-lg bg-primary/10 text-primary"><Pencil :size="18" aria-hidden="true" /></span>
              <span>
                <span class="block font-semibold">Edit server</span>
                <span class="mt-1 block text-sm text-base-content/60">Change settings, files, and scripts.</span>
              </span>
            </router-link>
            <button class="group flex min-h-28 flex-col items-start gap-3 rounded-box border border-base-300 bg-base-200/40 p-4 text-left transition-colors hover:border-secondary/40 hover:bg-base-200" :disabled="cloning" @click="handleClone">
              <span class="grid size-9 place-items-center rounded-lg bg-secondary/10 text-secondary">
                <span v-if="cloning" class="loading loading-spinner loading-sm" aria-hidden="true"></span>
                <CopyPlus v-else :size="18" aria-hidden="true" />
              </span>
              <span>
                <span class="block font-semibold">{{ cloning ? 'Cloning…' : 'Clone server' }}</span>
                <span class="mt-1 block text-sm text-base-content/60">Create an editable copy of this server.</span>
              </span>
            </button>
            <button class="group flex min-h-28 flex-col items-start gap-3 rounded-box border border-base-300 bg-base-200/40 p-4 text-left transition-colors hover:border-accent/40 hover:bg-base-200" :disabled="exporting" @click="handleExport">
              <span class="grid size-9 place-items-center rounded-lg bg-accent/10 text-accent">
                <span v-if="exporting" class="loading loading-spinner loading-sm" aria-hidden="true"></span>
                <FileDown v-else :size="18" aria-hidden="true" />
              </span>
              <span>
                <span class="block font-semibold">{{ exporting ? 'Exporting…' : 'Export server' }}</span>
                <span class="mt-1 block text-sm text-base-content/60">Download configuration and bundled files.</span>
              </span>
            </button>
          </div>
        </section>
        <section class="border-t border-error/50 pt-6" aria-labelledby="server-danger-heading">
          <h2 id="server-danger-heading" class="text-lg font-semibold text-error">Danger zone</h2>
          <p class="text-sm opacity-70 mt-2 mb-4">Deleting removes the server record and unused uploaded archive and config files. It does not stop or uninstall the server on the agent.</p>
          <button class="btn btn-sm btn-error btn-outline" :disabled="deleting" @click="handleDelete">
            <span v-if="deleting" class="loading loading-spinner loading-xs"></span>
            Delete server
          </button>
        </section>
      </div>

      <input id="server-tab-console" v-model="activeTab" type="radio" name="server-detail-tabs" value="console" autocomplete="off" class="tab" aria-label="Console" />
      <div id="server-panel-console" role="tabpanel" aria-labelledby="server-tab-console" class="tab-content border-base-300 bg-base-100 p-6">
      <RconConsole v-if="showStaffDetails && server.id === parseId()" :key="server.id" ref="rconConsole" :server="server" :is-admin="isAdmin" @configure="configureRcon" />
      </div>

      <LibraryFileAttachments v-if="isImported && server.id === parseId()" hidden :target="{ kind: 'server', id: server.id }" @update:attached="attachedLibraryFiles = $event" />

      <input v-if="!isImported" id="server-tab-files" v-model="activeTab" type="radio" name="server-detail-tabs" value="files" autocomplete="off" class="tab" aria-label="Files" />
      <div v-if="!isImported" id="server-panel-files" role="tabpanel" aria-labelledby="server-tab-files" class="tab-content border-base-300 bg-base-100 p-6">
      <LibraryFileAttachments
        v-if="server.id === parseId()"
        :target="{ kind: 'server', id: server.id }"
        :show-downloads="isAdmin"
        layout="grid"
        class="mb-6"
        @update:attached="attachedLibraryFiles = $event"
      />
      </div>

      <input id="server-tab-diagnostics" v-if="isAdmin && !isImported" v-model="activeTab" type="radio" name="server-detail-tabs" value="diagnostics" autocomplete="off" class="tab" aria-label="Diagnostics" />
      <div v-if="isAdmin && !isImported" id="server-panel-diagnostics" role="tabpanel" aria-labelledby="server-tab-diagnostics" class="tab-content border-base-300 bg-base-100 p-6">
      <ServerLogs v-if="isAdmin" :key="server.id" :server-id="server.id" :agent-id="server.agentId" />

      <RunScriptPreviews
        v-if="isAdmin"
        :key="server.id"
        :record="server"
        :server-configs="scriptConfigFiles"
        :server-config-fields="scriptConfigFields"
        :server-library-files="attachedLibraryFiles"
        show-agent-defaults
      />
      </div>
      </div>
    </template>

    <div v-else class="text-center py-12 opacity-60">Server not found.</div>
  </PageLayout>
  <div v-if="showConvertModal && isAdmin && isImported" class="modal modal-open" role="dialog" aria-modal="true" aria-labelledby="server-convert-title">
    <div class="modal-box">
      <h3 id="server-convert-title" class="font-bold text-lg">Convert to local server</h3>
      <p class="py-4">Make <strong>{{ server?.name }}</strong> a local server? Its imported badge and repository tracking will be removed. Its agent, configuration, files, scripts, and running state will remain unchanged.</p>
      <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
      <div class="modal-action">
        <button class="btn btn-ghost" :disabled="converting" @click="showConvertModal = false">Cancel</button>
        <button class="btn btn-primary" :disabled="converting" @click="handleConvert">
          <span v-if="converting" class="loading loading-spinner loading-sm"></span>
          Convert to local server
        </button>
      </div>
    </div>
  </div>
  <router-view />
  </div>
</template>
