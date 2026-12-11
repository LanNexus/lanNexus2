<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import * as Blockly from 'blockly';
import {
  createWorkspace,
  destroyWorkspace,
  generateCode,
  loadFromJSON,
  resizeWorkspace,
  scheduleCenter,
  createToolboxConfig,
  createBlocklyTheme,
  setWorkspaceServerContext,
  validateWorkspaceOperation,
} from '../blocky';
import type { EditorType, ServerConfig, ServerLibraryFile, ScriptOperation } from '../blocky';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue?: Record<string, unknown>;
    code?: string;
    disabled?: boolean;
    readOnly?: boolean;
    visible?: boolean;
    fullscreen?: boolean;
    editorType?: EditorType;
    operation?: ScriptOperation;
    includeGameKey?: boolean;
    serverConfigs?: ServerConfig[];
    serverConfigFields?: { key: string }[];
    serverLibraryFiles?: ServerLibraryFile[];
    launchVariables?: string[];
    customVars?: boolean;
    /** CSS height of the workspace when not fullscreen. */
    height?: string;
  }>(),
  {
    code: '',
    visible: true,
    editorType: 'both',
    includeGameKey: false,
    serverConfigs: () => [],
    serverConfigFields: () => [],
    customVars: true,
    height: '320px',
  },
);

const emit = defineEmits<{
  change: [code: string, state: Record<string, unknown>];
  'load-failed': [];
  'toggle-fullscreen': [];
}>();

const workspaceDiv = ref<HTMLDivElement | null>(null);
const loadFailed = ref(false);
const validationError = ref('');
let workspace: Blockly.WorkspaceSvg | null = null;
let themeObserver: MutationObserver | undefined;
let savedState = '';
let lastEmittedState = '';
let edited = false;
let disposed = false;
const previewState = computed(() => props.readOnly ? JSON.stringify(props.modelValue ?? {}) : '');

function getState(): Record<string, unknown> {
  return workspace ? Blockly.serialization.workspaces.save(workspace) : {};
}

function flush(): { code: string; state: Record<string, unknown> } {
  if (props.readOnly) return { code: props.code, state: props.modelValue ?? {} };
  const state = getState();
  validateWorkspaceOperation(state, props.operation);
  // Merely opening a saved workspace must not rewrite its companion script.
  if (workspace && JSON.stringify(state) !== savedState) edited = true;
  if (!workspace || !edited) {
    return { code: props.code, state: props.modelValue ?? {} };
  }
  return { code: generateCode(workspace), state: getState() };
}

function syncFlyoutScrollbar(selector: string) {
  const flyout = workspaceDiv.value?.querySelector(selector);
  const scrollbar = flyout?.nextElementSibling;
  const handle = scrollbar?.querySelector('.blocklyScrollbarHandle');
  if (!(flyout instanceof SVGElement) || !(handle instanceof SVGElement)) return;
  const hidden = flyout.getAttribute('display') === 'none' || flyout.style.display === 'none';
  handle.style.display = hidden ? 'none' : 'block';
  if (hidden) scrollbar?.setAttribute('width', '0');
  else scrollbar?.removeAttribute('width');
}

function onChange(event: Blockly.Events.Abstract) {
  if (!workspace || disposed) return;
  if (event.isUiEvent) {
    if (event.type === 'trashcan_open' || event.type === 'toolbox_item_select') {
      nextTick(() => {
        syncFlyoutScrollbar('.blocklyTrashcanFlyout');
        syncFlyoutScrollbar('.blocklyToolboxFlyout');
      });
    }
    return;
  }
  let result: ReturnType<typeof flush>;
  try {
    result = flush();
    validationError.value = '';
  } catch (error) {
    validationError.value = error instanceof Error ? error.message : 'Invalid workspace';
    return;
  }
  const serialized = JSON.stringify(result.state);
  if (!edited || serialized === lastEmittedState) return;
  lastEmittedState = serialized;
  emit('change', result.code, result.state);
}

watch(() => [props.fullscreen, props.visible], async () => {
  Blockly.hideChaff();
  await nextTick();
  if (workspace && !disposed && props.visible) {
    if (props.readOnly && props.fullscreen) scheduleCenter(workspace);
    else resizeWorkspace(workspace);
  }
});

watch(() => [props.serverConfigs, props.serverConfigFields, props.serverLibraryFiles, props.launchVariables], () => {
  if (workspace && !disposed) {
    setWorkspaceServerContext(workspace, {
      serverConfigs: props.serverConfigs,
      serverConfigFields: props.serverConfigFields,
      serverLibraryFiles: props.serverLibraryFiles,
      launchVariables: props.launchVariables,
    });
  }
}, { deep: true });

watch(previewState, (state) => {
  if (!workspace || !props.readOnly || disposed) return;
  Blockly.Events.disable();
  try {
    loadFailed.value = !loadFromJSON(workspace, state);
  } finally {
    Blockly.Events.enable();
  }
});

onMounted(async () => {
  await nextTick();
  if (disposed || !workspaceDiv.value?.isConnected) return;

  Blockly.Events.disable();
  try {
    workspace = createWorkspace({
      workspaceContainer: workspaceDiv.value,
      readOnly: props.readOnly,
      toolboxDefinition: props.readOnly ? undefined : createToolboxConfig({
        editorType: props.editorType,
        operation: props.operation,
        includeGameKey: props.includeGameKey,
        serverConfigs: props.serverConfigs,
        serverConfigFields: props.serverConfigFields,
        serverLibraryFiles: props.serverLibraryFiles,
        launchVariables: props.launchVariables,
        customVars: props.customVars,
      }),
      themeFactory: createBlocklyTheme,
    });
    if (props.readOnly) {
      setWorkspaceServerContext(workspace, {
        serverConfigs: props.serverConfigs,
        serverConfigFields: props.serverConfigFields,
        serverLibraryFiles: props.serverLibraryFiles,
        launchVariables: props.launchVariables,
      });
    }
    if (props.modelValue && Object.keys(props.modelValue).length > 0) {
      if (!loadFromJSON(workspace, JSON.stringify(props.modelValue))) {
        loadFailed.value = true;
        if (!props.readOnly) emit('load-failed');
      }
    }
    if (!props.readOnly) {
      savedState = JSON.stringify(getState());
      lastEmittedState = savedState;
    }
  } finally {
    Blockly.Events.enable();
  }

  if (!props.readOnly) workspace.addChangeListener(onChange);
  themeObserver = new MutationObserver(() => {
    workspace?.setTheme(createBlocklyTheme(Blockly));
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class'],
  });
});

onBeforeUnmount(() => {
  disposed = true;
  themeObserver?.disconnect();
  if (workspace) {
    destroyWorkspace(workspace);
    workspace.dispose();
    workspace = null;
  }
});

defineExpose({ getState, flush });
</script>

<template>
    <div
      class="blockly-editor relative w-full"
      :class="{ 'flex min-h-0 flex-1 flex-col': fullscreen }"
    >
      <div v-if="!readOnly || loadFailed" class="flex shrink-0 items-center justify-between pb-2">
        <span v-if="validationError" class="text-error text-sm" role="alert">{{ validationError }}</span>
        <span v-else-if="loadFailed" class="text-error text-sm" role="alert">
          {{ readOnly ? 'The saved Blockly workspace could not be displayed.' : 'The saved workspace could not be loaded. The original script has been preserved.' }}
        </span>
        <span v-else />
        <button
          v-if="!readOnly"
          type="button"
          class="btn btn-outline btn-sm"
          :aria-pressed="fullscreen"
          @click="emit('toggle-fullscreen')"
        >
          {{ fullscreen ? 'Exit Fullscreen' : 'Fullscreen' }}
        </button>
      </div>
      <div
        ref="workspaceDiv"
        class="blockly-workspace w-full"
        :class="[fullscreen ? 'min-h-0 flex-1' : '', { 'opacity-50 pointer-events-none': disabled }]"
        :style="fullscreen ? undefined : { height }"
      />
    </div>
</template>

<style>
.blockly-fullscreen-active .blocklyWidgetDiv,
.blockly-fullscreen-active .blocklyDropDownDiv,
.blockly-fullscreen-active .blocklyTooltipDiv {
  z-index: 100;
}

.blocklyHtmlInput {
  background-color: white;
  color: #111827;
}

.app-blockly-theme .blocklyCommentText {
  fill: var(--color-base-content);
}

.app-blockly-theme .blocklyCommentTextarea {
  background-color: var(--color-base-200);
  color: var(--color-base-content);
  border: 1px solid var(--color-base-300);
}

.app-blockly-theme .blocklyCommentHandleFill {
  fill: color-mix(in oklch, var(--color-base-content) 60%, transparent);
}

.app-blockly-theme .blocklyCommentHandleTarget {
  fill: var(--color-accent);
}
</style>
