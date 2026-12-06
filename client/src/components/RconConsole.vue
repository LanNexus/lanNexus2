<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { RefreshCw, Send, Trash2 } from 'lucide-vue-next';
import { getRconStatus, sendRconCommand } from '../api/servers';
import type { ServerDetail } from '../api/servers';
import { parseMinecraftFormatting } from '../utils/minecraft-format';

const props = defineProps<{ server: ServerDetail; isAdmin: boolean }>();
const emit = defineEmits<{ configure: [] }>();
const configured = ref(false);
const loading = ref(false);
const sending = ref(false);
const command = ref('');
const history = ref<string[]>([]);
const historyIndex = ref(0);
const historyDraft = ref('');
const error = ref('');
const entries = ref<{ command: string; output: string }[]>([]);
const formattedEntries = computed(() => entries.value.map((entry) => ({
  ...entry,
  segments: parseMinecraftFormatting(entry.output || '(No output)'),
})));
const output = ref<HTMLElement | null>(null);
const ready = computed(() => configured.value && props.server.status === 'running' && props.server.agent?.status === 'online');
let refreshSequence = 0;

async function refresh() {
  const sequence = ++refreshSequence;
  loading.value = true;
  error.value = '';
  try {
    const status = await getRconStatus(props.server.id);
    if (sequence === refreshSequence) configured.value = status.configured;
  } catch {
    if (sequence === refreshSequence) { configured.value = false; error.value = 'Failed to load RCON status.'; }
  } finally {
    if (sequence === refreshSequence) loading.value = false;
  }
}

defineExpose({ refresh });

async function send() {
  const text = command.value;
  if (!ready.value || sending.value || !text.trim()) return;
  if (history.value.at(-1) !== text) history.value = [...history.value, text].slice(-100);
  historyIndex.value = history.value.length;
  historyDraft.value = '';
  sending.value = true;
  error.value = '';
  try {
    const result = await sendRconCommand(props.server.id, text);
    entries.value = [...entries.value, { command: text, output: result.output.slice(0, 32768) + (result.output.length > 32768 ? '\n[Output truncated]' : '') }].slice(-50);
    command.value = '';
    await nextTick();
    if (output.value) output.value.scrollTop = output.value.scrollHeight;
  } catch (cause: any) {
    const response = cause?.response;
    error.value = response?.data?.message || 'No response received; the command may have run. Check before retrying.';
  } finally { sending.value = false; }
}

function navigateHistory(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !history.value.length) return;
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    if (historyIndex.value === history.value.length) historyDraft.value = command.value;
    historyIndex.value = Math.max(0, historyIndex.value - 1);
    command.value = history.value[historyIndex.value] ?? '';
  } else if (event.key === 'ArrowDown' && historyIndex.value < history.value.length) {
    event.preventDefault();
    historyIndex.value++;
    command.value = history.value[historyIndex.value] ?? historyDraft.value;
  }
}

onMounted(refresh);
onUnmounted(() => { refreshSequence++; });
</script>

<template>
  <section class="card bg-base-100 shadow-md mb-6" aria-labelledby="rcon-console-title">
    <div class="card-body">
      <div class="flex items-center justify-between gap-3">
        <h2 id="rcon-console-title" class="card-title">RCON Console</h2>
        <div class="flex gap-2">
          <button type="button" class="btn btn-sm btn-ghost btn-square" aria-label="Refresh RCON status" title="Refresh RCON status" :disabled="loading" @click="refresh"><RefreshCw :size="16" /></button>
          <button type="button" class="btn btn-sm btn-ghost btn-square" aria-label="Clear console" title="Clear console" :disabled="!entries.length" @click="entries = []"><Trash2 :size="16" /></button>
        </div>
      </div>
      <p v-if="loading" role="status" class="text-sm opacity-70">Loading RCON status...</p>
      <p v-else-if="!configured && !error" class="text-sm opacity-70">RCON is not configured. <button v-if="isAdmin" type="button" class="link" @click="emit('configure')">Configure RCON</button></p>
      <p v-else-if="configured && !ready" class="text-sm opacity-70">Server must be running on an online agent.</p>
      <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
      <div ref="output" role="log" aria-label="RCON output" tabindex="0" class="h-64 overflow-auto rounded bg-base-200 p-3 font-mono text-xs">
        <div v-for="(entry, index) in formattedEntries" :key="index" class="mb-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span class="font-semibold">&gt; {{ entry.command }}</span><br />
          <span v-for="(segment, segmentIndex) in entry.segments" :key="segmentIndex" :style="{
            color: segment.color,
            fontWeight: segment.bold ? 'bold' : undefined,
            fontStyle: segment.italic ? 'italic' : undefined,
            textDecoration: [segment.underline && 'underline', segment.strikethrough && 'line-through'].filter(Boolean).join(' ') || undefined,
          }">{{ segment.text }}</span>
        </div>
      </div>
      <form class="flex gap-2" @submit.prevent="send">
        <label for="rcon-command" class="sr-only">RCON command</label>
        <input id="rcon-command" v-model="command" class="input input-bordered min-w-0 flex-1 font-mono" autocomplete="off" placeholder="Command" :disabled="!ready || sending" maxlength="8192" @keydown="navigateHistory" />
        <button type="submit" class="btn btn-primary" :disabled="!ready || sending || !command.trim()"><Send :size="16" /> Send</button>
      </form>
    </div>
  </section>
</template>