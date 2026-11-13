<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useServersStore } from '../stores/servers';
import { useAuthStore } from '../stores/auth';
import { listGames } from '../api/games';
import { listAgents } from '../api/agents';
import type { Game } from '../api/games';
import type { Agent } from '../api/agents';
import type { ServerDetail, CreateServerPayload } from '../api/servers';
import type { ServerConfig as BlocklyServerConfig } from '../blocky';
import PageLayout from '../components/PageLayout.vue';
import FormField from '../components/FormField.vue';
import RunScripts from '../components/RunScripts.vue';

const router = useRouter();
const route = useRoute();
const store = useServersStore();
const auth = useAuthStore();

const isEdit = computed(() => route.name === 'server-edit');
const formError = ref('');
const loading = ref(false);
const saving = ref(false);

const games = ref<Game[]>([]);
const agents = ref<Agent[]>([]);

// Run scripts editor — flushed before submit so pending block edits are saved.
const runScriptsRef = ref<InstanceType<typeof RunScripts> | null>(null);

const form = ref({
  name: '',
  gameId: '',
  agentId: '' as string,
  executable: '',
  gamedigType: '',
  queryPort: '',
  serverPort: '',
  maxPlayers: '',
  autoStart: false,
  serverConfig: '',
});

const scripts = ref<Record<string, string>>({
  install: '',
  uninstall: '',
  play: '',
  stop: '',
  query: '',
});

type BlocklyState = Record<string, unknown>;
const blockly = ref<Record<string, BlocklyState>>({
  install: {},
  uninstall: {},
  play: {},
  stop: {},
  query: {},
});
const serverConfigs = ref<BlocklyServerConfig[]>([]);

// Archive state. In create mode the file is held until the server exists.
const currentArchive = ref<string | null>(null);
const pendingArchive = ref<File | null>(null);
const archiveUploading = ref(false);

// Guards against creating a duplicate server when a post-create archive upload fails.
const createdServerId = ref<number | null>(null);

const gameOptions = computed(() => [
  { value: '', label: 'Select a game' },
  ...games.value.map((game) => ({ value: game.id, label: game.name })),
]);

const selectedGame = computed(() => games.value.find((game) => game.id === form.value.gameId));

// Tracks the previously selected game so changing the game updates fields that
// were inherited from it, while leaving manual overrides alone.
const previousGame = ref<Game | null>(null);
const suppressGamePrefill = ref(false);

function onGameChange(): void {
  const game = selectedGame.value;
  if (!game) return;

  const prev = previousGame.value;
  const previousAuto = prev ? `${prev.name} Server` : '';
  const previousGamedig = prev?.gamedigType ?? '';
  const previousQuery = prev?.queryPort != null ? String(prev.queryPort) : '';

  if (!form.value.name.trim() || form.value.name === previousAuto) {
    form.value.name = `${game.name} Server`;
  }
  if (!form.value.gamedigType.trim() || form.value.gamedigType === previousGamedig) {
    form.value.gamedigType = game.gamedigType ?? '';
  }
  if (!form.value.queryPort.trim() || form.value.queryPort === previousQuery) {
    form.value.queryPort = game.queryPort != null ? String(game.queryPort) : '';
  }
  previousGame.value = game;
}

watch(
  () => form.value.gameId,
  () => {
    if (suppressGamePrefill.value) return;
    onGameChange();
  },
);

const agentOptions = computed(() => [
  { value: '', label: 'Unassigned' },
  ...agents.value.map((agent) => ({ value: String(agent.id), label: agent.name })),
]);

function applyServer(server: ServerDetail) {
  // Applying a server must not trigger the game-change prefill.
  suppressGamePrefill.value = true;

  form.value = {
    name: server.name,
    gameId: server.gameId,
    agentId: server.agentId != null ? String(server.agentId) : '',
    executable: server.executable ?? '',
    gamedigType: server.gamedigType ?? '',
    queryPort: server.queryPort != null ? String(server.queryPort) : '',
    serverPort: server.serverPort != null ? String(server.serverPort) : '',
    maxPlayers: server.maxPlayers != null ? String(server.maxPlayers) : '',
    autoStart: server.autoStart,
    serverConfig: server.serverConfig ? JSON.stringify(server.serverConfig, null, 2) : '',
  };
  scripts.value = {
    install: server.install ?? '',
    uninstall: server.uninstall ?? '',
    play: server.play ?? '',
    stop: server.stop ?? '',
    query: server.query ?? '',
  };
  blockly.value = {
    install: (server.installBlockly ?? {}) as BlocklyState,
    uninstall: (server.uninstallBlockly ?? {}) as BlocklyState,
    play: (server.playBlockly ?? {}) as BlocklyState,
    stop: (server.stopBlockly ?? {}) as BlocklyState,
    query: (server.queryBlockly ?? {}) as BlocklyState,
  };
  serverConfigs.value = server.configs.map(({ name, url }) => ({ name, url }));
  currentArchive.value = server.archive;
  previousGame.value = games.value.find((game) => game.id === server.gameId) ?? null;
  nextTick(() => {
    suppressGamePrefill.value = false;
  });
}

function parseServerId(): number | null {
  const id = Number(route.params.id);
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function loadOptions() {
  const [gameResult, agentResult] = await Promise.allSettled([
    listGames({ perPage: 100 }),
    listAgents({ perPage: 100 }),
  ]);
  if (gameResult.status === 'fulfilled') games.value = gameResult.value.items;
  if (agentResult.status === 'fulfilled') agents.value = agentResult.value.items;
}

async function loadServerForEdit() {
  const id = parseServerId();
  if (id === null) {
    formError.value = 'Invalid server id.';
    return;
  }
  const server = await store.fetchServer(id);
  if (server) {
    applyServer(server);
  } else {
    formError.value = 'Server not found.';
  }
}

async function onArchiveChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  if (isEdit.value) {
    const id = parseServerId();
    if (id === null) {
      input.value = '';
      return;
    }
    archiveUploading.value = true;
    formError.value = '';
    try {
      const updated = await store.uploadArchive(id, file);
      currentArchive.value = updated.archive;
    } catch (e: any) {
      formError.value = e?.response?.data?.message || 'Failed to upload archive.';
      input.value = '';
    } finally {
      archiveUploading.value = false;
    }
    return;
  }

  pendingArchive.value = file;
}

function clearPendingArchive() {
  pendingArchive.value = null;
}

async function removeArchive() {
  const id = parseServerId();
  if (id === null) return;
  formError.value = '';
  try {
    const updated = await store.removeArchive(id);
    currentArchive.value = updated.archive;
  } catch (e: any) {
    formError.value = e?.response?.data?.message || 'Failed to remove archive.';
  }
}

/** Parse the server config textarea. Returns an error string when invalid. */
function buildServerConfig(): { config?: Record<string, unknown>; error?: string } {
  const raw = form.value.serverConfig.trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { error: 'Server config must be a JSON object.' };
    }
    return { config: parsed as Record<string, unknown> };
  } catch {
    return { error: 'Server config is not valid JSON.' };
  }
}

async function save() {
  formError.value = '';

  // A blank name is derived from the game on the server.
  const name = form.value.name.trim();
  if (!form.value.gameId) {
    formError.value = 'Game is required.';
    return;
  }

  const { config, error } = buildServerConfig();
  if (error) {
    formError.value = error;
    return;
  }

  // Flush any block edits that have not emitted a change event yet.
  runScriptsRef.value?.flush();

  const payload: CreateServerPayload = {
    name,
    gameId: form.value.gameId,
    agentId: form.value.agentId ? Number(form.value.agentId) : null,
    executable: form.value.executable.trim() || undefined,
    gamedigType: form.value.gamedigType.trim() || undefined,
    queryPort: form.value.queryPort ? Number(form.value.queryPort) : undefined,
    serverPort: form.value.serverPort ? Number(form.value.serverPort) : undefined,
    maxPlayers: form.value.maxPlayers ? Number(form.value.maxPlayers) : undefined,
    autoStart: form.value.autoStart,
    serverConfig: config,
    // Send null (not undefined) when a script is cleared, so the partial
    // update persists NULL instead of leaving the stored script unchanged.
    install: scripts.value.install || null,
    uninstall: scripts.value.uninstall || null,
    play: scripts.value.play || null,
    stop: scripts.value.stop || null,
    query: scripts.value.query || null,
    installBlockly: Object.keys(blockly.value.install).length ? blockly.value.install : undefined,
    uninstallBlockly: Object.keys(blockly.value.uninstall).length
      ? blockly.value.uninstall
      : undefined,
    playBlockly: Object.keys(blockly.value.play).length ? blockly.value.play : undefined,
    stopBlockly: Object.keys(blockly.value.stop).length ? blockly.value.stop : undefined,
    queryBlockly: Object.keys(blockly.value.query).length ? blockly.value.query : undefined,
  };

  saving.value = true;
  try {
    if (isEdit.value) {
      const id = parseServerId();
      if (id === null) {
        formError.value = 'Invalid server id.';
        return;
      }
      await store.updateServer(id, payload);
      router.push(`/servers/${id}`);
      return;
    }

    let serverId = createdServerId.value;
    if (serverId === null) {
      const server = await store.createServer(payload);
      serverId = server.id;
      createdServerId.value = serverId;
    } else {
      // A previous submit created the server but failed to upload the archive.
      // Persist any edits before retrying the upload.
      await store.updateServer(serverId, payload);
    }

    if (pendingArchive.value) {
      try {
        await store.uploadArchive(serverId, pendingArchive.value);
      } catch (e: any) {
        // The server exists; stay on the form so a retry does not create a duplicate.
        formError.value =
          e?.response?.data?.message || 'Server created, but the archive upload failed.';
        return;
      }
    }

    router.push(`/servers/${serverId}`);
  } catch (e: any) {
    formError.value = e?.response?.data?.message || 'Failed to save server. Please try again.';
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  if (auth.user?.role !== 'admin') {
    router.replace(auth.user ? '/' : '/login');
    return;
  }

  loading.value = true;
  try {
    await loadOptions();
    if (isEdit.value) await loadServerForEdit();
  } finally {
    loading.value = false;
  }
});

// Route reuse: navigating between server edit routes does not remount this view.
watch(
  () => route.params.id,
  async (newId, oldId) => {
    if (newId === oldId || !isEdit.value) return;
    formError.value = '';
    createdServerId.value = null;
    loading.value = true;
    try {
      await loadServerForEdit();
    } finally {
      loading.value = false;
    }
  },
);
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>{{ isEdit ? 'Edit Server' : 'New Server' }}</template>

    <template #actions>
      <router-link
        :to="isEdit ? `/servers/${route.params.id}` : '/servers'"
        class="btn btn-sm btn-ghost"
      >
        Cancel
      </router-link>
    </template>

    <div v-if="formError" class="alert alert-error text-sm py-2 mb-4">
      {{ formError }}
    </div>

    <form @submit.prevent="save" class="flex flex-col gap-6">
      <!-- Basic Info -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Basic Info</h2>

          <FormField
            v-model="form.name"
            label="Name"
            id="server-name"
            name="name"
            placeholder="Defaults to the game name + Server"
          />

          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField
              v-model="form.gameId"
              label="Game"
              id="server-game"
              name="gameId"
              variant="select"
              :options="gameOptions"
              required
            />
            <FormField
              v-model="form.agentId"
              label="Agent"
              id="server-agent"
              name="agentId"
              variant="select"
              :options="agentOptions"
            />
          </div>
        </div>
      </div>

      <!-- Archive -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Archive</h2>
          <p class="text-sm opacity-60">
            Upload a ZIP archive containing the game server files.
          </p>

          <div
            v-if="currentArchive"
            class="flex items-center gap-3 p-3 bg-base-200 rounded-lg"
          >
            <span class="text-sm truncate flex-1 font-mono">{{ currentArchive }}</span>
            <a
              :href="currentArchive"
              target="_blank"
              rel="noopener"
              class="btn btn-sm btn-outline"
            >
              Download
            </a>
            <button
              v-if="isEdit"
              type="button"
              class="btn btn-sm btn-error"
              @click="removeArchive"
            >
              Remove
            </button>
          </div>

          <div
            v-else-if="pendingArchive"
            class="flex items-center gap-3 p-3 bg-base-200 rounded-lg"
          >
            <span class="text-sm truncate flex-1">{{ pendingArchive.name }}</span>
            <span class="text-xs opacity-60">Will upload on save</span>
            <button
              type="button"
              class="btn btn-sm btn-ghost"
              @click="clearPendingArchive"
            >
              Clear
            </button>
          </div>

          <input
            id="file-archive"
            type="file"
            accept=".zip"
            :disabled="archiveUploading"
            class="file-input file-input-bordered w-full"
            @change="onArchiveChange"
          />
          <span v-if="archiveUploading" class="text-xs opacity-60 flex items-center gap-1">
            <span class="loading loading-spinner loading-xs"></span>
            Uploading archive...
          </span>
        </div>
      </div>

      <!-- Connection -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Connection</h2>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField
              v-model="form.executable"
              label="Executable"
              id="server-executable"
              name="executable"
              placeholder="e.g. srcds_run"
            />
            <FormField
              v-model="form.gamedigType"
              label="GameDig Type"
              id="server-gamedig-type"
              name="gamedigType"
              placeholder="e.g. csgo, valve, minecraft"
            />
            <FormField
              v-model="form.queryPort"
              label="Query Port"
              id="server-query-port"
              name="queryPort"
              type="number"
              placeholder="e.g. 27015"
            />
            <FormField
              v-model="form.serverPort"
              label="Server Port"
              id="server-server-port"
              name="serverPort"
              type="number"
              placeholder="e.g. 27015"
            />
            <FormField
              v-model="form.maxPlayers"
              label="Max Players"
              id="server-max-players"
              name="maxPlayers"
              type="number"
              placeholder="e.g. 24"
            />
          </div>

          <label class="label cursor-pointer justify-start gap-2">
            <input
              id="server-auto-start"
              name="autoStart"
              v-model="form.autoStart"
              type="checkbox"
              class="checkbox"
            />
            <span class="label-text">Auto-start with agent</span>
          </label>
        </div>
      </div>

      <!-- Server Config -->
      <div class="card bg-base-100 shadow-md">
        <div class="card-body">
          <h2 class="card-title">Server Config</h2>
          <p class="text-sm opacity-60">
            Optional JSON key/value overrides passed to the server at runtime.
          </p>
          <FormField
            v-model="form.serverConfig"
            label="Config JSON"
            id="server-config"
            name="serverConfig"
            variant="textarea"
            :rows="6"
            placeholder='{ "sv_password": "secret" }'
          />
        </div>
      </div>

      <!-- Run Scripts -->
      <RunScripts
        ref="runScriptsRef"
        editor-type="server"
        :server-configs="serverConfigs"
        :custom-vars="true"
        :install="scripts.install"
        :uninstall="scripts.uninstall"
        :play="scripts.play"
        :stop="scripts.stop"
        :query="scripts.query"
        :install-blockly="blockly.install"
        :uninstall-blockly="blockly.uninstall"
        :play-blockly="blockly.play"
        :stop-blockly="blockly.stop"
        :query-blockly="blockly.query"
        @change="scripts = $event"
        @update:blockly="blockly = $event"
      />

      <!-- Actions -->
      <div class="flex gap-2">
        <button type="submit" class="btn btn-primary" :disabled="saving">
          <span v-if="saving" class="loading loading-spinner loading-sm"></span>
          {{ isEdit ? 'Save Changes' : 'Create Server' }}
        </button>
        <router-link
          :to="isEdit ? `/servers/${route.params.id}` : '/servers'"
          class="btn btn-ghost"
        >
          Cancel
        </router-link>
      </div>
    </form>
  </PageLayout>
</template>
