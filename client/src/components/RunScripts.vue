<script setup lang="ts">
import { ref, computed } from 'vue';
import BlocklyEditor from './BlocklyEditor.vue';
import type { EditorType, ServerConfig } from '../blocky';

const props = defineProps<{
  /** Install script source */
  install?: string;
  /** Uninstall script source */
  uninstall?: string;
  /** Play / start script source */
  play?: string;
  /** Stop script source */
  stop?: string;
  /** Query / health-check script source */
  query?: string;
  /** Blockly workspace state per script (serialized JSON objects) */
  installBlockly?: Record<string, unknown> | null;
  uninstallBlockly?: Record<string, unknown> | null;
  playBlockly?: Record<string, unknown> | null;
  stopBlockly?: Record<string, unknown> | null;
  queryBlockly?: Record<string, unknown> | null;
  /** Which toolbox catalog to show */
  editorType?: EditorType;
  /** Include the game key variable */
  includeGameKey?: boolean;
  /** Downloadable server configs */
  serverConfigs?: ServerConfig[];
  /** Show the Custom Vars category */
  customVars?: boolean;
}>();

const emit = defineEmits<{
  /** Emits the full script map on every code change */
  change: [scripts: Record<string, string>];
  /** Emits blockly state per script (JSON objects) */
  'update:blockly': [blockly: Record<string, Record<string, unknown>>];
}>();

interface ScriptTab {
  key: string;
  label: string;
  description: string;
}

const TABS: ScriptTab[] = [
  { key: 'install', label: 'Install', description: 'Download, extract, and configure the game server files.' },
  { key: 'uninstall', label: 'Uninstall', description: 'Stop the server and remove all game files.' },
  { key: 'play', label: 'Play', description: 'Launch the game server process.' },
  { key: 'stop', label: 'Stop', description: 'Gracefully stop a running game server.' },
  { key: 'query', label: 'Query', description: 'Health-check / status query for the server.' },
];

const activeTab = ref('install');

// Reactive map of all script values, initialized from props
const scripts = ref<Record<string, string>>({
  install: props.install ?? '',
  uninstall: props.uninstall ?? '',
  play: props.play ?? '',
  stop: props.stop ?? '',
  query: props.query ?? '',
});

// Blockly workspace state per script (serialized JSON objects)
type BlocklyState = Record<string, unknown>;
const blocklyState = ref<Record<string, BlocklyState>>({
  install: (props.installBlockly ?? {}) as BlocklyState,
  uninstall: (props.uninstallBlockly ?? {}) as BlocklyState,
  play: (props.playBlockly ?? {}) as BlocklyState,
  stop: (props.stopBlockly ?? {}) as BlocklyState,
  query: (props.queryBlockly ?? {}) as BlocklyState,
});

function onBlocklyChange(code: string, state: Record<string, unknown>) {
  scripts.value[activeTab.value] = code;
  blocklyState.value[activeTab.value] = state;
  emit('change', { ...scripts.value });
  emit('update:blockly', { ...blocklyState.value });
}

/** Saved workspace state could not be loaded — clear it so the raw script is preserved. */
function onLoadFailed() {
  blocklyState.value[activeTab.value] = {};
  emit('update:blockly', { ...blocklyState.value });
}

const activeTabMeta = computed(() => TABS.find((t) => t.key === activeTab.value)!);

const editorRef = ref<InstanceType<typeof BlocklyEditor> | null>(null);

/**
 * Flush the active editor's current code/state into the parent. Blockly change
 * events are asynchronous, so this catches edits made just before a tab switch
 * or form submit that have not been emitted yet.
 */
function flushActiveTab() {
  const flushed = editorRef.value?.flush();
  if (!flushed) return;
  const key = activeTab.value;
  // Never wipe a raw script with an empty workspace. This happens when a saved
  // workspace cannot be loaded (e.g. it used blocks that no longer exist).
  if (!flushed.code && scripts.value[key]) return;
  const stateChanged = JSON.stringify(blocklyState.value[key]) !== JSON.stringify(flushed.state);
  const codeChanged = scripts.value[key] !== flushed.code;
  if (!stateChanged && !codeChanged) return;
  scripts.value[key] = flushed.code;
  blocklyState.value[key] = flushed.state;
  emit('change', { ...scripts.value });
  emit('update:blockly', { ...blocklyState.value });
}

// A script saved as raw code has no visual blocks; warn before it is replaced.
const showCodeOnlyWarning = computed(() => {
  const key = activeTab.value;
  return Boolean(scripts.value[key]) && Object.keys(blocklyState.value[key] ?? {}).length === 0;
});

function handleTabSelect(key: string) {
  if (key === activeTab.value) return;
  flushActiveTab();
  activeTab.value = key;
}

defineExpose({ flush: flushActiveTab });
</script>

<template>
  <div class="card bg-base-100 shadow-md">
    <div class="card-body">
      <h2 class="card-title">Run Scripts</h2>
      <p class="text-sm opacity-60">
        Arrange blocks to build each lifecycle script. The generated JavaScript is executed by the Agent on the server.
      </p>

      <!-- Tab navigation -->
      <div class="tabs tabs-boxed mt-4 flex-wrap">
        <button
          v-for="tab in TABS"
          :key="tab.key"
          type="button"
          class="tab"
          :class="{ 'tab-active': activeTab === tab.key }"
          @click="handleTabSelect(tab.key)"
        >
          {{ tab.label }}
          <span
            v-if="scripts[tab.key]"
            class="badge badge-xs badge-success ml-1"
          />
        </button>
      </div>

      <!-- Active tab description -->
      <p class="text-xs opacity-50 mt-3">{{ activeTabMeta.description }}</p>

      <!-- Code-only scripts have no blocks to edit; warn before replacing. -->
      <div v-if="showCodeOnlyWarning" class="alert alert-warning text-sm py-2 mt-3">
        This script was saved as code and has no visual blocks. Adding blocks will replace it.
      </div>

      <!-- Blockly visual editor. Keyed by tab so each script gets its own workspace. -->
      <div class="mt-2">
        <BlocklyEditor
          ref="editorRef"
          :key="activeTab"
          :model-value="blocklyState[activeTab] || undefined"
          :editor-type="editorType"
          :include-game-key="includeGameKey"
          :server-configs="serverConfigs"
          :custom-vars="customVars"
          @change="onBlocklyChange"
          @load-failed="onLoadFailed"
        />
      </div>
    </div>
  </div>
</template>
