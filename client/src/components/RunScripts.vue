<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import BlocklyEditor from './BlocklyEditor.vue';
import { getLaunchVariables, validateWorkspaceOperation, type EditorType, type ServerConfig, type ServerLibraryFile, type ScriptOperation } from '../blocky';

const props = defineProps<{
  /** Install script source */
  install?: string;
  /** Uninstall script source */
  uninstall?: string;
  prePlay?: string;
  prePlayBlockly?: Record<string, unknown> | null;
  /** Play / start script source */
  play?: string;
  join?: string;
  joinBlockly?: Record<string, unknown> | null;
  scriptTarget?: 'game' | 'server';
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
  /** Current server field definitions; never runtime values. */
  serverConfigFields?: { key: string }[];
  serverLibraryFiles?: ServerLibraryFile[];
  /** Show the Custom Vars category */
  customVars?: boolean;
  /** CSS height of the non-fullscreen Blockly workspace. */
  editorHeight?: string;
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

const tabs = computed(() => {
  const result = [...TABS];
  if (props.scriptTarget === 'game') {
    result.splice(2, 0, { key: 'prePlay', label: 'Before Launch', description: 'Prepare the game before Play or Join Server.' });
    result.splice(4, 0, { key: 'join', label: 'Join Server', description: 'Connect the game client to the selected server.' });
  }
  return result;
});

const activeTab = ref('install');
const editorVersion = ref(0);
// Keep fullscreen outside the keyed editor so lifecycle tab switches retain it.
const isFullscreen = ref(false);
let previousOverflow = '';

function restoreBody() {
  document.body.style.overflow = previousOverflow;
  document.body.classList.remove('blockly-fullscreen-active');
}

function toggleFullscreen() {
  if (isFullscreen.value) {
    restoreBody();
  } else {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('blockly-fullscreen-active');
  }
  isFullscreen.value = !isFullscreen.value;
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && isFullscreen.value) {
    event.preventDefault();
    toggleFullscreen();
  }
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  if (isFullscreen.value) restoreBody();
});

// Reactive map of all script values, initialized from props
const scripts = ref<Record<string, string>>({
  install: props.install ?? '',
  uninstall: props.uninstall ?? '',
  ...(props.scriptTarget === 'game' ? { prePlay: props.prePlay ?? '' } : {}),
  play: props.play ?? '',
  ...(props.scriptTarget === 'game' ? { join: props.join ?? '' } : {}),
  stop: props.stop ?? '',
  query: props.query ?? '',
});

// Blockly workspace state per script (serialized JSON objects)
type BlocklyState = Record<string, unknown>;
const blocklyState = ref<Record<string, BlocklyState>>({
  install: (props.installBlockly ?? {}) as BlocklyState,
  uninstall: (props.uninstallBlockly ?? {}) as BlocklyState,
  ...(props.scriptTarget === 'game' ? { prePlay: (props.prePlayBlockly ?? {}) as BlocklyState } : {}),
  play: (props.playBlockly ?? {}) as BlocklyState,
  ...(props.scriptTarget === 'game' ? { join: (props.joinBlockly ?? {}) as BlocklyState } : {}),
  stop: (props.stopBlockly ?? {}) as BlocklyState,
  query: (props.queryBlockly ?? {}) as BlocklyState,
});

const launchVariables = computed(() => props.scriptTarget === 'game' && ['play', 'join'].includes(activeTab.value)
  ? scripts.value.prePlay?.trim() ? getLaunchVariables(blocklyState.value.prePlay) : [] : undefined);

function onBlocklyChange(code: string, state: Record<string, unknown>) {
  validateWorkspaceOperation(state, activeTab.value as ScriptOperation);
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

const activeTabMeta = computed(() => tabs.value.find((t) => t.key === activeTab.value)!);
const validationError = ref('');

const editorRef = ref<InstanceType<typeof BlocklyEditor> | null>(null);

/**
 * Flush the active editor's current code/state into the parent. Blockly change
 * events are asynchronous, so this catches edits made just before a tab switch
 * or form submit that have not been emitted yet.
 */
function flushActiveTab(validateSavedOperations = true) {
  const flushed = editorRef.value?.flush();
  if (props.scriptTarget === 'game') {
    for (const operation of ['prePlay', 'join'] as const) {
      if (validateSavedOperations || activeTab.value === operation) {
        validateWorkspaceOperation(activeTab.value === operation && flushed ? flushed.state : blocklyState.value[operation], operation);
      }
    }
  }
  if (!flushed) return;
  const key = activeTab.value;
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
  try {
    flushActiveTab(false);
    validationError.value = '';
  } catch (error) {
    validationError.value = error instanceof Error ? error.message : 'Invalid workspace';
    if (!['prePlay', 'join'].includes(activeTab.value)) return;
    const draft = editorRef.value?.getState?.();
    if (draft) {
      blocklyState.value[activeTab.value] = draft;
      emit('update:blockly', { ...blocklyState.value });
    }
  }
  activeTab.value = key;
  if (key === 'join' || key === 'prePlay') {
    try {
      validateWorkspaceOperation(blocklyState.value[key], key);
    } catch (error) {
      validationError.value = error instanceof Error ? error.message : 'Invalid workspace';
    }
  }
}

function replaceOperation(operation: string, code: string, state: BlocklyState) {
  scripts.value[operation] = code;
  blocklyState.value[operation] = state;
  if (activeTab.value === operation) editorVersion.value++;
}

defineExpose({ flush: flushActiveTab, replaceOperation });
</script>

<template>
  <div class="card bg-base-100 shadow-md">
    <div class="card-body">
      <h2 class="card-title">Run Scripts</h2>

      <Teleport to="body" :disabled="!isFullscreen">
        <div :class="isFullscreen ? 'fixed inset-0 z-[90] flex min-h-0 flex-col bg-base-100 p-4' : ''">
          <!-- Tab navigation -->
          <div class="tabs tabs-boxed !flex shrink-0 flex-wrap" :class="{ 'mt-4': !isFullscreen }">
            <button
              v-for="tab in tabs"
              :key="tab.key"
              type="button"
              class="tab shrink-0 whitespace-nowrap"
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
          <p class="text-xs opacity-50 mt-3 shrink-0 flex-none">{{ activeTabMeta.description }}</p>
          <p v-if="validationError" class="text-error text-sm" role="alert">{{ validationError }}</p>

          <!-- Code-only scripts have no blocks to edit; warn before replacing. -->
          <div v-if="showCodeOnlyWarning" class="alert alert-warning text-sm py-2 mt-3 shrink-0">
            This script was saved as code and has no visual blocks. Adding blocks will replace it.
          </div>

          <!-- Blockly visual editor. Keyed by tab so each script gets its own workspace. -->
          <div class="mt-2" :class="{ 'flex min-h-0 flex-1 flex-col': isFullscreen }">
            <BlocklyEditor
              ref="editorRef"
              :key="`${activeTab}-${editorVersion}`"
              :model-value="blocklyState[activeTab] || undefined"
              :code="scripts[activeTab]"
              :editor-type="editorType"
              :operation="activeTab as ScriptOperation"
              :include-game-key="includeGameKey"
              :server-configs="serverConfigs"
              :server-library-files="serverLibraryFiles"
              :server-config-fields="serverConfigFields"
              :launch-variables="launchVariables"
              :custom-vars="customVars"
              :height="editorHeight"
              :fullscreen="isFullscreen"
              @toggle-fullscreen="toggleFullscreen"
              @change="onBlocklyChange"
              @load-failed="onLoadFailed"
            />
          </div>
        </div>
      </Teleport>
    </div>
  </div>
</template>
