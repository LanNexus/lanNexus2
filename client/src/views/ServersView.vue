<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { Server as ServerIcon, Download, Upload } from 'lucide-vue-next';
import { useServersStore } from '../stores/servers';
import { useAuthStore } from '../stores/auth';
import { listGames } from '../api/games';
import { listAgents } from '../api/agents';
import type { Game } from '../api/games';
import type { Agent } from '../api/agents';
import type { Server, ServerStatus } from '../api/servers';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';

const store = useServersStore();
const auth = useAuthStore();
const isAdmin = computed(() => auth.user?.role === 'admin');
const { servers, meta, loading, searchTerm, gameFilter, agentFilter, statusFilter } =
  storeToRefs(store);

const currentPage = ref(1);
const searchInput = ref(searchTerm.value);
const games = ref<Game[]>([]);
const agents = ref<Agent[]>([]);
const importing = ref(false);
const importInput = ref<HTMLInputElement | null>(null);

const STATUS_OPTIONS: { value: ServerStatus | ''; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'running', label: 'Running' },
  { value: 'starting', label: 'Starting' },
  { value: 'stopping', label: 'Stopping' },
  { value: 'stopped', label: 'Stopped' },
];

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

async function loadServers() {
  if (!isAdmin.value) store.setAgentFilter('');
  await store.fetchServers({ page: currentPage.value });
}

function onSearchInput() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    currentPage.value = 1;
    store.setSearch(searchInput.value.trim());
    loadServers();
  }, 300);
}

function onGameChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  currentPage.value = 1;
  store.setGameFilter(value);
  loadServers();
}

function onAgentChange(event: Event) {
  if (!isAdmin.value) return;
  const value = (event.target as HTMLSelectElement).value;
  currentPage.value = 1;
  store.setAgentFilter(value ? Number(value) : '');
  loadServers();
}

function onStatusChange() {
  currentPage.value = 1;
  store.setStatusFilter(statusFilter.value);
  loadServers();
}

async function onImportChange(event: Event) {
  if (!isAdmin.value) return;
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  importing.value = true;
  try {
    await store.importServer(file);
    await loadServers();
  } catch (e: any) {
    window.alert(e?.response?.data?.message || 'Failed to import server.');
  } finally {
    importing.value = false;
    input.value = '';
  }
}

function handlePageChange(page: number) {
  currentPage.value = page;
  loadServers();
}

function statusLabel(status: ServerStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function statusBadgeClass(status: ServerStatus): string {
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

/** Install column: `isInstalled` wins, otherwise the install job state is shown. */
function installBadge(server: Server): { label: string; class: string } {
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

onMounted(async () => {
  await Promise.all([
    loadServers(),
    listGames({ perPage: 100 })
      .then((result) => {
        games.value = result.items;
      })
      .catch(() => {
        games.value = [];
      }),
    isAdmin.value ? listAgents({ perPage: 100 })
      .then((result) => {
        agents.value = result.items;
      })
      .catch(() => {
        agents.value = [];
      }) : Promise.resolve(),
  ]);
});

watch(isAdmin, (admin) => {
  if (!admin) {
    agents.value = [];
    currentPage.value = 1;
    loadServers();
  }
});

onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>Servers</template>
    <template #subtitle>Game server instances hosted on agents</template>

    <template #actions>
      <button
        v-if="isAdmin"
        class="btn btn-sm"
        :disabled="importing"
        @click="importInput?.click()"
      >
        <span v-if="importing" class="loading loading-spinner loading-xs"></span>
        <Upload :size="16" />
        Import Server
      </button>
      <router-link v-if="isAdmin" to="/servers/new" class="btn btn-primary btn-sm">Add Server</router-link>
      <input
        v-if="isAdmin"
        ref="importInput"
        type="file"
        accept=".zip"
        class="hidden"
        @change="onImportChange"
      />
    </template>

    <!-- Filters -->
    <div class="flex flex-wrap gap-2 mb-4">
      <input
        v-model="searchInput"
        type="text"
        placeholder="Search by name..."
        class="input input-bordered input-sm w-56"
        @input="onSearchInput"
      />
      <select
        class="select select-bordered select-sm"
        :value="gameFilter"
        @change="onGameChange"
      >
        <option value="">All Games</option>
        <option v-for="game in games" :key="game.id" :value="game.id">
          {{ game.name }}
        </option>
      </select>
      <select
        v-if="isAdmin"
        class="select select-bordered select-sm"
        :value="agentFilter"
        @change="onAgentChange"
      >
        <option value="">All Agents</option>
        <option v-for="agent in agents" :key="agent.id" :value="String(agent.id)">
          {{ agent.name }}
        </option>
      </select>
      <select
        v-model="statusFilter"
        class="select select-bordered select-sm"
        @change="onStatusChange"
      >
        <option v-for="opt in STATUS_OPTIONS" :key="opt.value" :value="opt.value">
          {{ opt.label }}
        </option>
      </select>
    </div>

    <!-- Servers table -->
    <div class="bg-base-100 rounded-xl shadow overflow-hidden">
      <div class="overflow-x-auto">
        <table class="table table-sm">
          <thead>
            <tr>
              <th>Name</th>
              <th>Game</th>
              <th>Agent</th>
              <th>Status</th>
              <th>Install</th>
              <th>Players</th>
              <th>Archive</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="server in servers" :key="server.id">
              <td>
                <router-link
                  :to="`/servers/${server.id}`"
                  class="link link-hover font-medium text-sm"
                >
                  {{ server.name }}
                </router-link>
                <span v-if="server.sourceRepoId != null" class="badge badge-sm badge-info ml-2">Imported</span>
              </td>
              <td class="text-sm opacity-80">{{ server.gameName || '-' }}</td>
              <td class="text-sm opacity-80">{{ server.agentName || '-' }}</td>
              <td>
                <span class="badge badge-sm" :class="statusBadgeClass(server.status)">
                  {{ statusLabel(server.status) }}
                </span>
              </td>
              <td>
                <span class="badge badge-sm" :class="installBadge(server).class">
                  {{ installBadge(server).label }}
                </span>
              </td>
              <td class="text-sm opacity-80">{{ server.currentPlayers ?? '-' }}</td>
              <td>
                <a
                  v-if="server.archive && server.sourceRepoId == null"
                  :href="server.archive"
                  target="_blank"
                  rel="noopener"
                  class="btn btn-xs btn-ghost btn-square"
                  aria-label="Download archive"
                >
                  <Download :size="14" />
                </a>
                <span v-else class="text-sm opacity-40">-</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Empty state -->
      <div
        v-if="!loading && servers.length === 0"
        class="flex flex-col items-center justify-center py-16"
      >
        <ServerIcon class="w-10 h-10 mb-3 opacity-20" />
        <p class="text-sm opacity-50">No servers found.</p>
      </div>
    </div>

    <Pagination
      v-if="meta.totalPages > 1"
      :current-page="currentPage"
      :total-pages="meta.totalPages"
      @page-change="handlePageChange"
    />
  </PageLayout>
</template>
