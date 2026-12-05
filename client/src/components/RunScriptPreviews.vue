<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue';
import { Code2, Maximize2, Minimize2 } from 'lucide-vue-next';
import type { ServerConfig, ServerLibraryFile } from '../blocky';

const BlocklyEditor = defineAsyncComponent(() => import('./BlocklyEditor.vue'));
const ScriptCodePreview = defineAsyncComponent(() => import('./ScriptCodePreview.vue'));
const scripts = [
  { key: 'install', workspace: 'installBlockly', label: 'Install' },
  { key: 'uninstall', workspace: 'uninstallBlockly', label: 'Uninstall' },
  { key: 'play', workspace: 'playBlockly', label: 'Play' },
  { key: 'join', workspace: 'joinBlockly', label: 'Join Server' },
  { key: 'stop', workspace: 'stopBlockly', label: 'Stop' },
  { key: 'query', workspace: 'queryBlockly', label: 'Query' },
] as const;

type Script = typeof scripts[number];
type ScriptRecord = Record<Exclude<Script['key'], 'join'>, string | null> &
  Record<Exclude<Script['workspace'], 'joinBlockly'>, Record<string, unknown> | null> &
  { join?: string | null; joinBlockly?: Record<string, unknown> | null };

const props = defineProps<{
  record: ScriptRecord;
  includeJoin?: boolean;
  showAgentDefaults?: boolean;
  serverConfigs?: ServerConfig[];
  serverConfigFields?: { key: string }[];
  serverLibraryFiles?: ServerLibraryFile[];
}>();

const expandedScripts = ref<Script['key'][]>([]);
const fullscreenScript = ref<Script['key'] | null>(null);
let previousOverflow = '';

function closeFullscreen() {
  if (fullscreenScript.value === null) return;
  fullscreenScript.value = null;
  document.body.style.overflow = previousOverflow;
  document.body.classList.remove('blockly-fullscreen-active');
}

function toggleFullscreen(key: Script['key']) {
  if (fullscreenScript.value !== null) {
    closeFullscreen();
    return;
  }
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  document.body.classList.add('blockly-fullscreen-active');
  fullscreenScript.value = key;
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && fullscreenScript.value !== null) {
    event.preventDefault();
    closeFullscreen();
  }
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  closeFullscreen();
});

function toggleCode(key: Script['key']) {
  expandedScripts.value = expandedScripts.value.includes(key)
    ? expandedScripts.value.filter(item => item !== key)
    : [...expandedScripts.value, key];
}

function savedWorkspace(state: Record<string, unknown> | null | undefined) {
  const blocks = state?.blocks as { blocks?: unknown } | undefined;
  return Array.isArray(blocks?.blocks) && blocks.blocks.length ? state : null;
}

const previews = computed(() => scripts.filter(({ key }) => key !== 'join' || props.includeJoin).map(({ key, workspace, label }) => ({
  key,
  label,
  workspace: savedWorkspace(props.record[workspace]),
  code: props.record[key] ?? '',
  hasCode: Boolean(props.record[key]?.trim()),
})).filter(preview => props.showAgentDefaults || preview.workspace || preview.hasCode));
</script>

<template>
  <div v-if="previews.length" class="card bg-base-100 shadow-md mb-6">
    <div class="card-body">
      <h2 class="card-title">Run Scripts</h2>
      <p v-if="showAgentDefaults" class="text-sm opacity-60">
        Server scripts only; game client scripts are not inherited. Unset scripts use the
        agent's built-in operation defaults.
      </p>
      <div class="space-y-3 mt-2">
        <div v-for="preview in previews" :key="preview.key" class="border border-base-300 rounded-lg overflow-hidden">
          <Teleport to="body" :disabled="fullscreenScript !== preview.key">
          <div :class="fullscreenScript === preview.key ? 'fixed inset-0 z-[90] flex min-h-0 flex-col bg-base-100 p-4' : ''">
          <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-base-200 border-b border-base-300">
            <span class="text-sm font-medium">{{ preview.label }}</span>
            <div class="flex items-center gap-3">
              <span v-if="preview.workspace" class="text-xs opacity-50">Read-only Blockly</span>
              <span v-else-if="preview.hasCode" class="text-xs opacity-50">Saved as JavaScript only</span>
              <span v-else class="text-xs opacity-50">Uses built-in agent default</span>
              <button
                v-if="preview.hasCode && (preview.workspace || fullscreenScript !== preview.key)"
                type="button"
                class="btn btn-outline btn-xs"
                :aria-expanded="expandedScripts.includes(preview.key)"
                @click="toggleCode(preview.key)"
              >
                <Code2 :size="14" aria-hidden="true" />
                {{ expandedScripts.includes(preview.key) ? (preview.workspace ? 'Show Blockly' : 'Hide Code') : 'Advanced' }}
              </button>
              <button
                v-if="preview.workspace || expandedScripts.includes(preview.key)"
                type="button"
                class="btn btn-ghost btn-xs btn-square"
                :aria-label="fullscreenScript === preview.key ? 'Exit fullscreen' : 'Fullscreen'"
                :title="fullscreenScript === preview.key ? 'Exit fullscreen' : 'Fullscreen'"
                :aria-pressed="fullscreenScript === preview.key"
                @click="toggleFullscreen(preview.key)"
              >
                <Minimize2 v-if="fullscreenScript === preview.key" :size="16" aria-hidden="true" />
                <Maximize2 v-else :size="16" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div v-if="preview.workspace || (expandedScripts.includes(preview.key) && preview.hasCode)" class="overflow-auto" :class="fullscreenScript === preview.key ? 'flex min-h-0 flex-1 flex-col' : 'h-[320px]'">
            <BlocklyEditor
              v-if="preview.workspace"
              v-show="!expandedScripts.includes(preview.key)"
              :fullscreen="fullscreenScript === preview.key"
              :visible="!expandedScripts.includes(preview.key)"
              :model-value="preview.workspace"
              :server-configs="serverConfigs"
              :server-config-fields="serverConfigFields"
              :server-library-files="serverLibraryFiles"
              read-only
            />
            <ScriptCodePreview
              v-if="expandedScripts.includes(preview.key) && preview.hasCode"
              :code="preview.code"
              :label="`${preview.label} saved JavaScript`"
            />
          </div>
          </div>
          </Teleport>
        </div>
      </div>
    </div>
  </div>
</template>
