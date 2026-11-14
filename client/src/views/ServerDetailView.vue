<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { Download, Upload, Trash2, RefreshCw, FileDown } from 'lucide-vue-next';
import { useServersStore } from '../stores/servers';
import { useAuthStore } from '../stores/auth';
import type { ServerDetail, ServerConfig } from '../api/servers';
import { formatBytes } from '../utils/format';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import ServerConfiguration from '../components/ServerConfiguration.vue';

const route = useRoute();
const router = useRouter();
const store = useServersStore();
const auth = useAuthStore();
const { current: server, loading, configs, liveStatus } = storeToRefs(store);

const error = ref('');
const statusError = ref('');
const statusLoading = ref(false);
const archiveUploading = ref(false);
const configUploading = ref(false);
const configName = ref('');
const configDescription = ref('');
const configFile = ref<File | null>(null);
const deleting = ref(false);
const exporting = ref(false);
const lifecycleLoading = ref(false);

const archiveInput = ref<HTMLInputElement | null>(null);
const configInput = ref<HTMLInputElement | null>(null);

const SCRIPT_TABS = [
  { key: 'install', label: 'Install' },
  { key: 'uninstall', label: 'Uninstall' },
  { key: 'play', label: 'Play' },
  { key: 'stop', label: 'Stop' },
  { key: 'query', label: 'Query' },
] as const;

const configFileName = computed(() => configFile.value?.name || 'No file selected');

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
      return { label: 'Installing', class: 'badge-warning' };
    case 'failed':
      return { label: 'Failed', class: 'badge-error' };
    default:
      return { label: 'Idle', class: 'badge-ghost' };
  }
}

async function onArchiveChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const id = parseId();
  if (id === null) return;

  archiveUploading.value = true;
  error.value = '';
  try {
    await store.uploadArchive(id, file);
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to upload archive.';
  } finally {
    archiveUploading.value = false;
    input.value = '';
  }
}

async function removeArchive() {
  const id = parseId();
  if (id === null || !server.value) return;
  if (!confirm(`Remove the archive from "${server.value.name}"?`)) return;

  error.value = '';
  try {
    await store.removeArchive(id);
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to remove archive.';
  }
}

function onConfigSelect(event: Event) {
  const input = event.target as HTMLInputElement;
  configFile.value = input.files?.[0] ?? null;
}

async function uploadConfig() {
  const file = configFile.value;
  if (!file) return;
  const id = parseId();
  if (id === null) return;

  configUploading.value = true;
  error.value = '';
  try {
    await store.uploadConfig(
      id,
      file,
      configName.value.trim() || undefined,
      configDescription.value.trim() || undefined,
    );
    configFile.value = null;
    configName.value = '';
    configDescription.value = '';
    if (configInput.value) configInput.value.value = '';
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to upload config.';
  } finally {
    configUploading.value = false;
  }
}

async function deleteConfig(config: ServerConfig) {
  const id = parseId();
  if (id === null) return;
  if (!confirm(`Delete config "${config.name}"? This cannot be undone.`)) return;

  error.value = '';
  try {
    await store.deleteConfig(id, config.id);
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to delete config.';
  }
}

async function queryStatus() {
  const id = parseId();
  if (id === null) return;

  statusLoading.value = true;
  statusError.value = '';
  try {
    await store.fetchLiveStatus(id);
  } catch (e: any) {
    statusError.value = e?.response?.data?.message || 'Failed to query server status.';
  } finally {
    statusLoading.value = false;
  }
}

async function runLifecycle(action: 'install' | 'uninstall' | 'start' | 'stop') {
  const id = parseId();
  if (id === null) return;

  if (
    action === 'uninstall' &&
    !confirm(`Uninstall "${server.value?.name}"? This removes the server files from the agent.`)
  ) {
    return;
  }

  lifecycleLoading.value = true;
  error.value = '';
  try {
    if (action === 'install') await store.installServer(id);
    else if (action === 'uninstall') await store.uninstallServer(id);
    else if (action === 'start') await store.startServer(id);
    else await store.stopServer(id);
  } catch (e: any) {
    error.value = e?.response?.data?.message || `Failed to ${action} the server.`;
  } finally {
    lifecycleLoading.value = false;
  }
}

async function handleDelete() {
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

onMounted(async () => {
  if (auth.user?.role !== 'admin') {
    router.replace(auth.user ? '/' : '/login');
    return;
  }
  await loadServer();
});

// Route reuse: navigating from one server to another does not remount this view.
watch(
  () => route.params.id,
  async (newId, oldId) => {
    if (newId === oldId) return;
    error.value = '';
    statusError.value = '';
    store.clearCurrent();
    await loadServer();
  },
);

onUnmounted(() => {
  store.clearCurrent();
  store.clearConfigs();
});
</script>

<template>
  <PageLayout :loading="loading">
    <template v-if="server">
      <!-- Breadcrumb -->
      <div class="text-sm opacity-70 mb-4">
        <router-link to="/servers" class="link link-hover">Servers</router-link>
        <span class="mx-1">/</span>
        <span>{{ server.name }}</span>
      </div>

      <div v-if="error" class="alert alert-error text-sm py-2 mb-4">{{ error }}</div>

      <!-- Info card -->
      <div class="bg-base-100 rounded-xl p-6 shadow mb-6">
        <div class="flex flex-wrap items-start justify-between gap-4 mb-4">
          <div class="min-w-0">
            <h1 class="text-3xl font-bold truncate">{{ server.name }}</h1>
            <p class="text-sm opacity-60 mt-1">Game server instance hosted on an agent</p>
          </div>
          <div class="flex gap-2">
            <span class="badge" :class="statusBadgeClass(server.status)">
              {{ statusLabel(server.status) }}
            </span>
            <span class="badge" :class="installBadge(server).class">
              {{ installBadge(server).label }}
            </span>
          </div>
        </div>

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
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Agent</dt>
            <dd class="font-medium text-sm">
              <template v-if="server.agent">
                <router-link
                  :to="`/agents/${server.agent.id}`"
                  class="link link-hover"
                >
                  {{ server.agent.name }}
                </router-link>
                <span class="opacity-60 font-mono text-xs ml-2">
                  {{ server.agent.ip
                  }}<template v-if="server.agent.apiPort">:{{ server.agent.apiPort }}</template>
                </span>
              </template>
              <span v-else>Unassigned</span>
            </dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Executable</dt>
            <dd class="font-mono text-sm">{{ server.executable || '-' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">GameDig Type</dt>
            <dd class="font-mono text-sm">{{ server.gamedigType || '-' }}</dd>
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
            <dt class="opacity-60 text-sm">Max Players</dt>
            <dd class="font-medium text-sm">{{ server.maxPlayers ?? '-' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Current Players</dt>
            <dd class="font-medium text-sm">{{ server.currentPlayers ?? '-' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">PID</dt>
            <dd class="font-mono text-sm">{{ server.pid ?? '-' }}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="opacity-60 text-sm">Auto-Start</dt>
            <dd class="font-medium text-sm">{{ server.autoStart ? 'Enabled' : 'Disabled' }}</dd>
          </div>
        </dl>
      </div>

      <!-- Admin actions -->
      <div class="flex flex-wrap gap-2 mb-6">
        <router-link :to="`/servers/${server.id}/edit`" class="btn btn-sm">Edit</router-link>
        <button
          class="btn btn-sm btn-outline"
          :disabled="exporting"
          @click="handleExport"
        >
          <span v-if="exporting" class="loading loading-spinner loading-xs"></span>
          <FileDown :size="16" />
          Export
        </button>
        <button class="btn btn-sm btn-outline btn-error" :disabled="deleting" @click="handleDelete">
          <span v-if="deleting" class="loading loading-spinner loading-xs"></span>
          Delete
        </button>
      </div>

      <!-- Lifecycle actions -->
      <div class="flex flex-wrap items-center gap-2 mb-6">
        <button
          class="btn btn-sm"
          :disabled="lifecycleLoading"
          @click="runLifecycle('install')"
        >
          <span v-if="lifecycleLoading" class="loading loading-spinner loading-xs"></span>
          Install
        </button>
        <button
          class="btn btn-sm"
          :disabled="lifecycleLoading"
          @click="runLifecycle('uninstall')"
        >
          Uninstall
        </button>
        <button
          class="btn btn-sm"
          :disabled="lifecycleLoading"
          @click="runLifecycle('start')"
        >
          Start
        </button>
        <button
          class="btn btn-sm"
          :disabled="lifecycleLoading"
          @click="runLifecycle('stop')"
        >
          Stop
        </button>
        <span class="text-xs opacity-50">
          The agent reports status back over the agent API.
        </span>
      </div>

      <ServerConfiguration v-if="auth.user?.role === 'admin'" :key="server.id" :server="server" />

      <!-- Archive -->
      <div class="card bg-base-100 shadow-md mb-6">
        <div class="card-body">
          <h2 class="card-title">Archive</h2>
          <p class="text-sm opacity-60">The game server files installed on the agent.</p>

          <div
            v-if="server.archive"
            class="flex flex-wrap items-center gap-3 p-3 bg-base-200 rounded-lg"
          >
            <span class="text-sm truncate flex-1 font-mono">{{ server.archive }}</span>
            <a
              :href="server.archive"
              target="_blank"
              rel="noopener"
              class="btn btn-sm btn-outline"
            >
              <Download :size="16" />
              Download
            </a>
            <button class="btn btn-sm btn-error" @click="removeArchive">Remove</button>
          </div>
          <p v-else class="text-sm opacity-50">No archive uploaded.</p>

          <div class="flex items-center gap-3 mt-2">
            <button
              class="btn btn-sm"
              :disabled="archiveUploading"
              @click="archiveInput?.click()"
            >
              <span v-if="archiveUploading" class="loading loading-spinner loading-xs"></span>
              <Upload :size="16" />
              Upload Archive
            </button>
            <input
              ref="archiveInput"
              type="file"
              accept=".zip"
              class="hidden"
              @change="onArchiveChange"
            />
          </div>
        </div>
      </div>

      <!-- Configs -->
      <div class="card bg-base-100 shadow-md mb-6">
        <div class="card-body">
          <h2 class="card-title">Configs</h2>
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
                <p class="text-sm font-medium truncate">{{ config.name }}</p>
                <p v-if="config.description" class="text-xs opacity-60 truncate">
                  {{ config.description }}
                </p>
                <p class="text-xs opacity-50 font-mono truncate">
                  {{ config.filename }} · {{ formatBytes(config.size ?? 0) }}
                </p>
              </div>
              <a
                :href="config.url"
                target="_blank"
                rel="noopener"
                class="btn btn-sm btn-outline"
              >
                <Download :size="16" />
                Download
              </a>
              <button
                class="btn btn-sm btn-ghost btn-square text-error"
                aria-label="Delete config"
                @click="deleteConfig(config)"
              >
                <Trash2 :size="16" />
              </button>
            </div>
          </div>
          <p v-else class="text-sm opacity-50 mt-2">No configs uploaded.</p>

          <div class="divider my-2">Upload Config</div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField
              v-model="configName"
              label="Name"
              id="config-name"
              name="configName"
              placeholder="Defaults to file name"
            />
            <FormField
              v-model="configDescription"
              label="Description"
              id="config-description"
              name="configDescription"
              placeholder="Optional"
            />
          </div>
          <div class="flex flex-wrap items-center gap-3 mt-4">
            <button
              type="button"
              class="btn btn-sm"
              :disabled="configUploading"
              @click="configInput?.click()"
            >
              <Upload :size="16" />
              Choose File
            </button>
            <span class="text-sm opacity-60">{{ configFileName }}</span>
            <button
              type="button"
              class="btn btn-sm btn-primary"
              :disabled="!configFile || configUploading"
              @click="uploadConfig"
            >
              <span v-if="configUploading" class="loading loading-spinner loading-xs"></span>
              Upload Config
            </button>
            <input
              ref="configInput"
              type="file"
              class="hidden"
              @change="onConfigSelect"
            />
          </div>
        </div>
      </div>

      <!-- Run Scripts -->
      <div class="card bg-base-100 shadow-md mb-6">
        <div class="card-body">
          <h2 class="card-title">Run Scripts</h2>
          <p class="text-sm opacity-60">
            Server scripts only; game client scripts are not inherited. Unset scripts use the
            agent's built-in operation defaults.
          </p>

          <div class="space-y-3 mt-2">
            <div
              v-for="tab in SCRIPT_TABS"
              :key="tab.key"
              class="border border-base-300 rounded-lg overflow-hidden"
            >
              <div
                class="flex items-center justify-between px-4 py-2 bg-base-200 border-b border-base-300"
              >
                <span class="text-sm font-medium">{{ tab.label }}</span>
                <span v-if="server[tab.key]" class="text-xs opacity-50">{{ tab.key }}.js</span>
                <span v-else class="text-xs opacity-50">Uses built-in agent default</span>
              </div>
              <pre
                v-if="server[tab.key]"
                class="p-4 text-sm font-mono overflow-x-auto bg-base-100 max-h-64"
              ><code>{{ server[tab.key] }}</code></pre>
            </div>
          </div>
        </div>
      </div>

      <!-- Live Status -->
      <div class="card bg-base-100 shadow-md mb-6">
        <div class="card-body">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 class="card-title">Live Status</h2>
              <p class="text-sm opacity-60">
                Query the running server over its network protocol.
              </p>
            </div>
            <button class="btn btn-sm" :disabled="statusLoading" @click="queryStatus">
              <span v-if="statusLoading" class="loading loading-spinner loading-xs"></span>
              <RefreshCw :size="16" />
              Query Status
            </button>
          </div>

          <div v-if="statusError" class="alert alert-error text-sm py-2 mt-3">
            {{ statusError }}
          </div>

          <div v-if="liveStatus" class="mt-4">
            <div class="flex flex-wrap items-center gap-2 mb-3">
              <span
                class="badge"
                :class="liveStatus.online ? 'badge-success' : 'badge-error'"
              >
                {{ liveStatus.online ? 'Online' : 'Offline' }}
              </span>
              <span class="text-sm font-medium">
                {{ liveStatus.name || 'Unknown server' }}
              </span>
            </div>

            <dl class="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
              <div>
                <dt class="opacity-60 text-xs">Map</dt>
                <dd class="font-medium">{{ liveStatus.map || '-' }}</dd>
              </div>
              <div>
                <dt class="opacity-60 text-xs">Players</dt>
                <dd class="font-medium">
                  {{ liveStatus.playerCount }}/{{ liveStatus.maxPlayers }}
                </dd>
              </div>
              <div>
                <dt class="opacity-60 text-xs">Ping</dt>
                <dd class="font-medium">{{ liveStatus.ping }} ms</dd>
              </div>
              <div>
                <dt class="opacity-60 text-xs">Version</dt>
                <dd class="font-medium">{{ liveStatus.version || '-' }}</dd>
              </div>
              <div>
                <dt class="opacity-60 text-xs">Host</dt>
                <dd class="font-medium font-mono">
                  {{ liveStatus.host
                  }}<template v-if="liveStatus.port">:{{ liveStatus.port }}</template>
                </dd>
              </div>
              <div>
                <dt class="opacity-60 text-xs">Protocol</dt>
                <dd class="font-medium">{{ liveStatus.type }}</dd>
              </div>
              <div>
                <dt class="opacity-60 text-xs">Password</dt>
                <dd class="font-medium">{{ liveStatus.password ? 'Yes' : 'No' }}</dd>
              </div>
              <div>
                <dt class="opacity-60 text-xs">Queried</dt>
                <dd class="font-medium">{{ formatDateTime(liveStatus.queriedAt) }}</dd>
              </div>
            </dl>

            <div v-if="liveStatus.players.length" class="mt-4">
              <h3 class="text-xs font-semibold opacity-50 uppercase tracking-wide mb-2">
                Players
              </h3>
              <div class="flex flex-wrap gap-2">
                <span
                  v-for="(player, index) in liveStatus.players"
                  :key="`${player.name}-${index}`"
                  class="badge badge-sm"
                >
                  {{ player.name
                  }}<template v-if="player.score != null"> · {{ player.score }}</template>
                </span>
              </div>
            </div>

            <div v-if="liveStatus.connect" class="mt-4">
              <span class="text-xs opacity-60 mr-2">Connect:</span>
              <code class="text-sm font-mono">{{ liveStatus.connect }}</code>
            </div>
          </div>
        </div>
      </div>
    </template>

    <div v-else class="text-center py-12 opacity-60">Server not found.</div>
  </PageLayout>
</template>
