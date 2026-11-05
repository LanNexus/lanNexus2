<script setup lang="ts">
import { ref, computed } from 'vue';
import BlocklyEditor from './BlocklyEditor.vue';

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
const editorMode = ref<'code' | 'visual'>('code');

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

function updateScript(key: string, value: string) {
  scripts.value[key] = value;
  emit('change', { ...scripts.value });
}

function onBlocklyChange(code: string, state: Record<string, unknown>) {
  scripts.value[activeTab.value] = code;
  blocklyState.value[activeTab.value] = state;
  emit('change', { ...scripts.value });
  emit('update:blockly', { ...blocklyState.value });
}

const activeTabMeta = computed(() => TABS.find((t) => t.key === activeTab.value)!);

const activeScript = computed({
  get: () => scripts.value[activeTab.value] ?? '',
  set: (val: string) => updateScript(activeTab.value, val),
});

const lineCount = computed(() => {
  const src = activeScript.value;
  if (!src) return 0;
  return src.split('\n').length;
});

function handleTabSelect(key: string) {
  activeTab.value = key;
}

function toggleMode() {
  editorMode.value = editorMode.value === 'code' ? 'visual' : 'code';
}
</script>

<template>
  <div class="card bg-base-100 shadow-md">
    <div class="card-body">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="card-title">Run Scripts</h2>
          <p class="text-sm opacity-60">JavaScript source executed by the Agent to manage the game server lifecycle.</p>
        </div>
        <div class="tabs tabs-boxed tabs-sm">
          <button
            type="button"
            class="tab tab-sm"
            :class="{ 'tab-active': editorMode === 'code' }"
            @click="editorMode = 'code'"
          >
            Code
          </button>
          <button
            type="button"
            class="tab tab-sm"
            :class="{ 'tab-active': editorMode === 'visual' }"
            @click="editorMode = 'visual'"
          >
            Visual
          </button>
        </div>
      </div>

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

      <!-- Code editor -->
      <label v-if="editorMode === 'code'" class="form-control mt-2">
        <textarea
          v-model="activeScript"
          :name="`script-${activeTab}`"
          :id="`script-${activeTab}`"
          class="textarea textarea-bordered font-mono text-sm min-h-[200px]"
          placeholder="// Enter JavaScript source for the Agent..."
          spellcheck="false"
        />
      </label>

      <!-- Blockly visual editor -->
      <div v-else class="mt-2">
        <BlocklyEditor
          :model-value="blocklyState[activeTab] || undefined"
          @change="onBlocklyChange"
        />
      </div>

      <!-- Footer info -->
      <div class="flex justify-between items-center mt-2">
        <span class="text-xs opacity-50">{{ lineCount }} lines</span>
        <span class="text-xs opacity-50">{{ activeTab }}.js</span>
      </div>
    </div>
  </div>
</template>
