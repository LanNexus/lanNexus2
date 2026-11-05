<script setup lang="ts">
import { ref, watch, onMounted } from 'vue';
import { storeToRefs } from 'pinia';
import { Activity } from 'lucide-vue-next';
import { useAgentsStore } from '../stores/agents';
import type { AgentLogLevel } from '../api/agents';
import FormField from './FormField.vue';
import Pagination from './Pagination.vue';

const props = defineProps<{
  agentId: number;
}>();

const store = useAgentsStore();
const { logs, logsMeta, logsLoading, logsLevel } = storeToRefs(store);

const currentPage = ref(1);
const levelFilter = ref<string>(logsLevel.value);
const newMessage = ref('');
const newLevel = ref('info');
const adding = ref(false);
const error = ref('');

const LEVEL_OPTIONS: { value: AgentLogLevel; label: string }[] = [
  { value: 'debug', label: 'Debug' },
  { value: 'info', label: 'Info' },
  { value: 'warn', label: 'Warn' },
  { value: 'error', label: 'Error' },
];

const LEVEL_BADGE: Record<AgentLogLevel, string> = {
  debug: 'badge-ghost',
  info: 'badge-info',
  warn: 'badge-warning',
  error: 'badge-error',
};

async function loadLogs() {
  await store.fetchLogs(props.agentId, { page: currentPage.value });
}

function handleLevelChange() {
  currentPage.value = 1;
  store.setLogsLevel(levelFilter.value as AgentLogLevel | '');
  loadLogs();
}

function handlePageChange(page: number) {
  currentPage.value = page;
  loadLogs();
}

async function handleAdd() {
  const message = newMessage.value.trim();
  if (!message) return;
  error.value = '';
  adding.value = true;
  try {
    await store.addLog(props.agentId, { level: newLevel.value as AgentLogLevel, message });
    newMessage.value = '';
    currentPage.value = 1;
    await loadLogs();
  } catch (e: any) {
    error.value = e?.response?.data?.message || 'Failed to add log';
  } finally {
    adding.value = false;
  }
}

function formatTimestamp(dateStr: string): string {
  return new Date(dateStr).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

onMounted(loadLogs);

// The parent detail view is reused when navigating between agents.
watch(
  () => props.agentId,
  () => {
    currentPage.value = 1;
    levelFilter.value = '';
    store.setLogsLevel('');
    store.clearLogs();
    loadLogs();
  },
);
</script>

<template>
  <div class="bg-base-100 rounded-xl p-6 shadow mt-6">
    <h3 class="text-sm font-semibold opacity-50 uppercase tracking-wide mb-4">Logs</h3>

    <div v-if="error" class="alert alert-error text-sm py-2 mb-4">{{ error }}</div>

    <!-- Add log -->
    <div class="flex flex-col gap-3 mb-4">
      <FormField
        v-model="newMessage"
        label="Message"
        id="agent-log-message"
        name="message"
        variant="textarea"
        :rows="2"
        placeholder="e.g. Agent reported low disk space"
      />
      <div class="flex gap-2 items-end">
        <div class="w-40">
          <FormField
            v-model="newLevel"
            label="Level"
            id="agent-log-level"
            name="level"
            variant="select"
            :options="LEVEL_OPTIONS"
          />
        </div>
        <button
          class="btn btn-sm btn-primary"
          :disabled="adding || !newMessage.trim()"
          @click="handleAdd"
        >
          <span v-if="adding" class="loading loading-spinner loading-sm"></span>
          Add Log
        </button>
      </div>
    </div>

    <!-- Filters -->
    <div class="flex flex-wrap gap-2 mb-4">
      <select
        v-model="levelFilter"
        class="select select-bordered select-sm"
        @change="handleLevelChange"
      >
        <option value="">All Levels</option>
        <option v-for="opt in LEVEL_OPTIONS" :key="opt.value" :value="opt.value">
          {{ opt.label }}
        </option>
      </select>
    </div>

    <!-- Logs table -->
    <div class="overflow-x-auto">
      <table class="table table-sm">
        <thead>
          <tr>
            <th class="w-48">Timestamp</th>
            <th class="w-20">Level</th>
            <th>Message</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="log in logs" :key="log.id">
            <td class="text-sm opacity-60 whitespace-nowrap">{{ formatTimestamp(log.timestamp) }}</td>
            <td>
              <span class="badge badge-sm" :class="LEVEL_BADGE[log.level]">
                {{ log.level }}
              </span>
            </td>
            <td class="font-mono text-sm break-words">{{ log.message }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="logsLoading" class="flex justify-center py-6">
      <span class="loading loading-spinner loading-sm"></span>
    </div>

    <div
      v-else-if="logs.length === 0"
      class="flex flex-col items-center justify-center py-12"
    >
      <Activity class="w-8 h-8 mb-2 opacity-20" />
      <p class="text-sm opacity-50">No logs recorded yet.</p>
    </div>

    <Pagination
      v-if="logsMeta.totalPages > 1"
      :current-page="currentPage"
      :total-pages="logsMeta.totalPages"
      @page-change="handlePageChange"
    />
  </div>
</template>
