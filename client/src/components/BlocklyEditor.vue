<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue';
import * as Blockly from 'blockly';
import {
  createWorkspace,
  destroyWorkspace,
  generateCode,
  loadFromJSON,
  resizeWorkspace,
  createToolboxConfig,
  createBlocklyTheme,
} from '../blocky';
import type { EditorType, ServerConfig } from '../blocky';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue?: Record<string, unknown>;
    code?: string;
    disabled?: boolean;
    editorType?: EditorType;
    includeGameKey?: boolean;
    serverConfigs?: ServerConfig[];
    customVars?: boolean;
  }>(),
  {
    code: '',
    editorType: 'both',
    includeGameKey: false,
    serverConfigs: () => [],
    customVars: true,
  },
);

const emit = defineEmits<{
  change: [code: string, state: Record<string, unknown>];
  'load-failed': [];
}>();

const workspaceDiv = ref<HTMLDivElement | null>(null);
const isFullscreen = ref(false);
const loadFailed = ref(false);
let workspace: Blockly.WorkspaceSvg | null = null;
let themeObserver: MutationObserver | undefined;
let savedState = '';
let lastEmittedState = '';
let edited = false;
let previousOverflow = '';
let disposed = false;

function getState(): Record<string, unknown> {
  return workspace ? Blockly.serialization.workspaces.save(workspace) : {};
}

function flush(): { code: string; state: Record<string, unknown> } {
  const state = getState();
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
  const result = flush();
  const serialized = JSON.stringify(result.state);
  if (!edited || serialized === lastEmittedState) return;
  lastEmittedState = serialized;
  emit('change', result.code, result.state);
}

function restoreBody() {
  document.body.style.overflow = previousOverflow;
  document.body.classList.remove('blockly-fullscreen-active');
}

async function toggleFullscreen() {
  Blockly.hideChaff();
  if (!isFullscreen.value) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('blockly-fullscreen-active');
  } else {
    restoreBody();
  }
  isFullscreen.value = !isFullscreen.value;
  await nextTick();
  if (workspace && !disposed) resizeWorkspace(workspace);
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && isFullscreen.value) {
    event.preventDefault();
    toggleFullscreen();
  }
}

onMounted(async () => {
  await nextTick();
  if (disposed || !workspaceDiv.value?.isConnected) return;

  Blockly.Events.disable();
  try {
    workspace = createWorkspace({
      workspaceContainer: workspaceDiv.value,
      toolboxDefinition: createToolboxConfig({
        editorType: props.editorType,
        includeGameKey: props.includeGameKey,
        serverConfigs: props.serverConfigs,
        customVars: props.customVars,
      }),
      themeFactory: createBlocklyTheme,
    });
    if (props.modelValue && Object.keys(props.modelValue).length > 0) {
      if (!loadFromJSON(workspace, JSON.stringify(props.modelValue))) {
        loadFailed.value = true;
        emit('load-failed');
      }
    }
    savedState = JSON.stringify(getState());
    lastEmittedState = savedState;
  } finally {
    Blockly.Events.enable();
  }

  workspace.addChangeListener(onChange);
  themeObserver = new MutationObserver(() => {
    workspace?.setTheme(createBlocklyTheme(Blockly));
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class'],
  });
  document.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  disposed = true;
  themeObserver?.disconnect();
  document.removeEventListener('keydown', onKeydown);
  if (isFullscreen.value) restoreBody();
  if (workspace) {
    destroyWorkspace(workspace);
    workspace.dispose();
    workspace = null;
  }
});

defineExpose({ getState, flush });
</script>

<template>
  <Teleport to="body" :disabled="!isFullscreen">
    <div
      class="blockly-editor w-full"
      :class="isFullscreen ? 'blockly-editor-fullscreen bg-base-100 p-4' : 'relative'"
    >
      <div class="flex items-center justify-between pb-2">
        <span v-if="loadFailed" class="text-error text-sm" role="alert">
          The saved workspace could not be loaded. The original script has been preserved.
        </span>
        <span v-else />
        <button
          type="button"
          class="btn btn-outline btn-sm"
          :aria-pressed="isFullscreen"
          @click="toggleFullscreen"
        >
          {{ isFullscreen ? 'Exit Fullscreen' : 'Fullscreen' }}
        </button>
      </div>
      <div
        ref="workspaceDiv"
        class="blockly-workspace w-full"
        :class="{ 'opacity-50 pointer-events-none': disabled }"
        :style="{ height: isFullscreen ? 'calc(100dvh - 6rem)' : '320px' }"
      />
    </div>
  </Teleport>
</template>

<style>
.blockly-editor-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  flex-direction: column;
}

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
  fill: oklch(var(--bc));
}

.app-blockly-theme .blocklyCommentTextarea {
  background-color: oklch(var(--b2));
  color: oklch(var(--bc));
  border: 1px solid oklch(var(--b3));
}

.app-blockly-theme .blocklyCommentHandleFill {
  fill: oklch(var(--bc) / 0.6);
}

.app-blockly-theme .blocklyCommentHandleTarget {
  fill: oklch(var(--a));
}
</style>
