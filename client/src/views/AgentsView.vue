<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { Server } from 'lucide-vue-next';
import { useAgentsStore } from '../stores/agents';
import { useAuthStore } from '../stores/auth';
import type { AgentStatus } from '../api/agents';
import PageLayout from '../components/PageLayout.vue';
import Pagination from '../components/Pagination.vue';

const router = useRouter();
const store = useAgentsStore();
const auth = useAuthStore();
const { agents, meta, loading, searchTerm, statusFilter: storeStatusFilter } = storeToRefs(store);

const currentPage = ref(1);
const searchInput = ref(searchTerm.value);
const statusFilter = ref<string>(storeStatusFilter.value);

const STATUS_OPTIONS: { value: AgentStatus | ''; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'online', label: 'Online' },
  { value: 'offline', label: 'Offline' },
];

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeAgentEvents: (() => void) | null = null;

async function loadAgents() {
  await store.fetchAgents({ page: currentPage.value });
}

function onSearchInput() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    currentPage.value = 1;
    store.setSearch(searchInput.value.trim());
    loadAgents();
  }, 300);
}

function onStatusChange() {
  currentPage.value = 1;
  store.setStatusFilter(statusFilter.value as AgentStatus | '');
  loadAgents();
}

function handlePageChange(page: number) {
  currentPage.value = page;
  loadAgents();
}

function formatLastSeen(dateStr: string | null): string {
  if (!dateStr) return 'Never';
  return new Date(dateStr).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

onMounted(() => {
  if (auth.user?.role !== 'admin') {
    router.replace('/');
    return;
  }
  unsubscribeAgentEvents = store.subscribeToAgentEvents();
  loadAgents();
});

onUnmounted(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
  unsubscribeAgentEvents?.();
});
</script>

<template>
  <PageLayout :loading="loading">
    <template #title>Agents</template>
    <template #subtitle>Machines reporting in to lanNexus2 and their activity</template>

    <template #actions>
      <router-link to="/agents/new" class="btn btn-primary btn-sm">Add Agent</router-link>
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
        v-model="statusFilter"
        class="select select-bordered select-sm"
        @change="onStatusChange"
      >
        <option v-for="opt in STATUS_OPTIONS" :key="opt.value" :value="opt.value">
          {{ opt.label }}
        </option>
      </select>
    </div>

    <!-- Agents table -->
    <div class="bg-base-100 rounded-xl shadow overflow-hidden">
      <div class="overflow-x-auto">
        <table class="table table-sm">
          <thead>
            <tr>
              <th>Name</th>
              <th>OS</th>
              <th>IP</th>
              <th>Status</th>
              <th>Version</th>
              <th>Last Seen</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="agent in agents" :key="agent.id">
              <td>
                <router-link :to="`/agents/${agent.id}`" class="link link-hover font-medium text-sm">
                  {{ agent.name }}
                </router-link>
              </td>
              <td class="text-sm opacity-80">{{ agent.os }}</td>
              <td class="font-mono text-sm opacity-80">{{ agent.ip }}</td>
              <td>
                <span
                  class="badge badge-sm"
                  :class="agent.status === 'online' ? 'badge-success' : 'badge-ghost'"
                >
                  {{ agent.status === 'online' ? 'Online' : 'Offline' }}
                </span>
              </td>
              <td class="text-sm opacity-80">{{ agent.version || 'unknown' }}</td>
              <td class="text-sm opacity-60">{{ formatLastSeen(agent.lastSeen) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Empty state -->
      <div v-if="!loading && agents.length === 0" class="flex flex-col items-center justify-center py-16">
        <Server class="w-10 h-10 mb-3 opacity-20" />
        <p class="text-sm opacity-50">No agents found.</p>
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
