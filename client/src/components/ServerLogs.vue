<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import type { AgentLog } from '../api/agents';
import { getServerLogs } from '../api/servers';
import { wsService } from '../services/websocket';

const props = defineProps<{ serverId: number; agentId: number | null }>();
const limit = 100;
const logs = ref<AgentLog[]>([]);
const loading = ref(false);
const error = ref('');
const connected = ref(wsService.connected);
const output = ref<HTMLElement | null>(null);
let followOutput = true;
let loadId = 0;

function orderedLogs(entries: AgentLog[]) {
  return [...new Map(entries.map((log) => [log.id, log])).values()]
    .sort((a, b) => a.id - b.id)
    .slice(-limit);
}

function onLog(payload: unknown) {
  const log = payload as AgentLog | null;
  const prefix = `[server=${props.serverId}`;
  if (log && log.agentId === props.agentId && typeof log.message === 'string' &&
      (log.message.startsWith(`${prefix}]`) || log.message.startsWith(`${prefix} job=`))) {
    logs.value = orderedLogs([...logs.value, log]);
  }
}

async function loadLogs() {
  const agentId = props.agentId;
  if (agentId === null) return;
  const request = ++loadId;
  const lastKnownId = logs.value.at(-1)?.id ?? 0;
  loading.value = true;
  error.value = '';
  try {
    const { items } = await getServerLogs(props.serverId);
    if (request !== loadId) return;
    const live = logs.value.filter((log) => log.id > lastKnownId);
    logs.value = orderedLogs([...items.filter((log) => log.agentId === agentId), ...live]);
  } catch {
    if (request === loadId) error.value = 'Failed to load server logs.';
  } finally {
    if (request === loadId) loading.value = false;
  }
}

function checkScroll() {
  const element = output.value;
  if (element) followOutput = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
}

function logText(message: string) {
  return message.replace(/^\[server=\d+(?: job=[0-9a-f-]+ op=(\w+))?\] /gim,
    (_, operation: string | undefined) => operation ? `[${operation}] ` : '');
}

watch(logs, () => {
  if (followOutput && output.value) output.value.scrollTop = output.value.scrollHeight;
}, { flush: 'post' });

watch(() => props.agentId, () => {
  ++loadId;
  loading.value = false;
  followOutput = true;
  logs.value = [];
  error.value = '';
  void loadLogs();
}, { flush: 'sync' });

let unsubscribeState: (() => void) | undefined;
onMounted(() => {
  wsService.on('agent:log', onLog);
  wsService.on('connection:ready', loadLogs);
  unsubscribeState = wsService.onState((online) => { connected.value = online; });
  void loadLogs();
});
onUnmounted(() => {
  ++loadId;
  wsService.off('agent:log', onLog);
  wsService.off('connection:ready', loadLogs);
  unsubscribeState?.();
});
</script>

<template>
  <section class="card bg-base-100 shadow-md mb-6" aria-labelledby="server-logs-heading">
    <div class="card-body">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 id="server-logs-heading" class="card-title">Server Logs</h2>
        <div v-if="agentId !== null" class="flex items-center gap-2">
          <span class="text-xs opacity-70">{{ connected ? 'Live updates' : 'Live updates disconnected' }}</span>
          <button type="button" class="btn btn-sm btn-outline" :disabled="loading" @click="loadLogs">Refresh</button>
        </div>
      </div>

      <p v-if="agentId === null" class="text-sm opacity-70">Assign an agent to see server logs.</p>
      <template v-else>
        <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
        <p v-if="loading && !logs.length" role="status" class="text-sm opacity-70">Loading logs…</p>
        <p v-else-if="!logs.length && !error" class="text-sm opacity-70">No server output recorded yet.</p>
        <div
          v-else-if="logs.length"
          ref="output"
          class="max-h-96 overflow-y-auto rounded bg-base-200 p-3 font-mono text-xs"
          role="region"
          aria-label="Recent server output"
          tabindex="0"
          @scroll="checkScroll"
        >
          <div v-for="log in logs" :key="log.id" class="flex items-baseline gap-2 py-0.5">
            <time :datetime="log.timestamp" :title="log.timestamp" class="shrink-0 opacity-70">
              {{ new Date(log.timestamp).toLocaleTimeString() }}
            </time>
            <span class="shrink-0 uppercase" :class="{ 'text-error': log.level === 'error', 'text-warning': log.level === 'warn' }">
              {{ log.level }}
            </span>
            <span class="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{{ logText(log.message) }}</span>
          </div>
        </div>
      </template>
    </div>
  </section>
</template>
