<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue';
import * as Blockly from 'blockly';
import {
  ensureRegistered,
  generateCode,
  createToolboxConfig,
  enforceWorkspaceRules,
  refreshVariableDropdowns,
  restorePendingVariableSelections,
} from '../blocky';
import type { EditorType, ServerConfig } from '../blocky';

const props = withDefaults(
  defineProps<{
    /** Existing workspace state (serialized JSON) to load */
    modelValue?: Record<string, unknown>;
    /** Whether the editor is disabled */
    disabled?: boolean;
    /** Which toolbox catalog to show */
    editorType?: EditorType;
    /** Include the game key variable */
    includeGameKey?: boolean;
    /** Downloadable server configs for the Download Config block */
    serverConfigs?: ServerConfig[];
    /** Show the Custom Vars category */
    customVars?: boolean;
  }>(),
  {
    editorType: 'both',
    includeGameKey: false,
    serverConfigs: () => [],
    customVars: true,
  },
);

const emit = defineEmits<{
  /** Emits generated JS code + serialized workspace state (JSON) */
  change: [code: string, state: Record<string, unknown>];
  /** Emits when saved workspace state could not be loaded */
  'load-failed': [];
}>();

const workspaceDiv = ref<HTMLDivElement | null>(null);
let workspace: Blockly.WorkspaceSvg | null = null;

const THEME_NAME = 'lannexus';

// ── Theme ──────────────────────────────────────────────────────────────

/**
 * Read the active daisyUI theme tokens. Values are OKLCH triplets such as
 * "49.12% 0.3096 275.75", so they are wrapped in oklch() for SVG fills.
 */
function readThemeColours() {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string) => styles.getPropertyValue(name).trim();
  return {
    b1: read('--b1'),
    b2: read('--b2'),
    bc: read('--bc'),
    p: read('--p'),
  };
}

function buildTheme(): Blockly.Theme {
  const c = readThemeColours();
  // Match the app's font stack so the editor does not look like a foreign widget.
  const family =
    getComputedStyle(document.body).fontFamily || 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  return Blockly.Theme.defineTheme(THEME_NAME, {
    name: THEME_NAME,
    base: Blockly.Themes.Classic,
    componentStyles: {
      workspaceBackgroundColour: `oklch(${c.b1})`,
      toolboxBackgroundColour: `oklch(${c.b2})`,
      toolboxForegroundColour: `oklch(${c.bc})`,
      flyoutBackgroundColour: `oklch(${c.b2})`,
      flyoutForegroundColour: `oklch(${c.bc})`,
      flyoutOpacity: 1,
      scrollbarColour: `oklch(${c.bc})`,
      scrollbarOpacity: 0.35,
      insertionMarkerColour: `oklch(${c.p})`,
      insertionMarkerOpacity: 0.3,
      markerColour: `oklch(${c.bc})`,
      cursorColour: `oklch(${c.bc})`,
      selectedGlowColour: `oklch(${c.p})`,
      selectedGlowOpacity: 0.3,
    },
    fontStyle: {
      family,
      weight: 'normal',
      size: 12,
    },
  });
}

/** Recolour the grid pattern lines, which Blockly creates with a fixed colour. */
function updateGridColour() {
  if (!workspaceDiv.value) return;
  const bc = getComputedStyle(document.documentElement).getPropertyValue('--bc').trim();
  if (!bc) return;
  workspaceDiv.value.querySelectorAll('[id^="blocklyGridPattern"] line').forEach((line) => {
    line.setAttribute('stroke', `oklch(${bc} / 0.18)`);
  });
}

function applyTheme() {
  if (!workspace) return;
  // setTheme() already refreshes the workspace and all subscribed components.
  workspace.setTheme(buildTheme());
  updateGridColour();
}

// ── Workspace lifecycle ────────────────────────────────────────────────

function initWorkspace() {
  // The component can unmount before the nextTick callback runs (e.g. a rapid
  // tab switch); never inject into a detached element.
  if (!workspaceDiv.value || !workspaceDiv.value.isConnected) return;

  // Register all Blocky blocks and generators exactly once.
  ensureRegistered();

  const toolbox = createToolboxConfig({
    editorType: props.editorType,
    includeGameKey: props.includeGameKey,
    serverConfigs: props.serverConfigs,
    customVars: props.customVars,
  });

  // Create the workspace and load its state without emitting change events.
  // Events are disabled while the workspace is built so rendering never
  // overwrites the script before the user has had a chance to edit it.
  Blockly.Events.disable();
  try {
    workspace = Blockly.inject(workspaceDiv.value, {
      toolbox,
      grid: { spacing: 20, length: 3, colour: '#ccc', snap: true },
      zoom: { controls: true, wheel: true, startScale: 0.8, minScale: 0.5, maxScale: 2 },
      trashcan: true,
      scrollbars: true,
      renderer: 'zelos',
      theme: buildTheme(),
    });

    // Load existing workspace state from JSON
    if (props.modelValue) {
      try {
        Blockly.serialization.workspaces.load(props.modelValue, workspace);
      } catch {
        // Deserialization is not atomic: blocks created before the failure
        // would otherwise remain and their generated code would overwrite the
        // raw script. Clear them and let the parent know to drop the stale
        // blockly state.
        workspace.clear();
        emit('load-failed');
      }
    }
  } finally {
    Blockly.Events.enable();
  }

  // Restore deferred dropdown selections, then enforce workspace rules.
  restorePendingVariableSelections(workspace);
  enforceWorkspaceRules(workspace);

  // Match the grid lines to the active theme
  updateGridColour();

  // Listen for changes. UI events (theme changes, viewport moves, selections)
  // must not regenerate the script — only real workspace edits should.
  workspace.addChangeListener((event: Blockly.Events.Abstract) => {
    if (!workspace) return;
    if (event.isUiEvent) return;
    enforceWorkspaceRules(workspace);
    refreshVariableDropdowns(workspace);
    // Serialize workspace to JSON state
    const state = Blockly.serialization.workspaces.save(workspace);
    // Generate JS from workspace
    const jsCode = generateCode(workspace);
    emit('change', jsCode, state);
  });

  // If the restored workspace generates code, emit it so the parent's raw
  // script stays in sync with the visual state. Empty workspaces are left
  // alone so a code-only script is never wiped by rendering.
  const jsCode = generateCode(workspace);
  if (jsCode) {
    const state = Blockly.serialization.workspaces.save(workspace);
    emit('change', jsCode, state);
  }
}

function getState(): Record<string, unknown> {
  if (!workspace) return {};
  return Blockly.serialization.workspaces.save(workspace);
}

/**
 * Synchronously return the current generated code and workspace state. Used by
 * the parent to flush pending edits before switching tabs or submitting, since
 * Blockly change events are asynchronous.
 */
function flush(): { code: string; state: Record<string, unknown> } {
  if (!workspace) return { code: '', state: {} };
  enforceWorkspaceRules(workspace);
  return {
    code: generateCode(workspace),
    state: Blockly.serialization.workspaces.save(workspace),
  };
}

let observer: MutationObserver | undefined;

onMounted(() => {
  // Wait one tick so the div has dimensions before Blockly injects
  nextTick(() => initWorkspace());

  observer = new MutationObserver(() => {
    applyTheme();
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
});

onBeforeUnmount(() => {
  observer?.disconnect();
  if (workspace) {
    workspace.dispose();
    workspace = null;
  }
});

// Expose for parent
defineExpose({ getState, flush });
</script>

<template>
  <div
    class="blockly-workspace w-full h-[400px] border border-base-300 rounded-lg"
    ref="workspaceDiv"
    :class="{ 'opacity-50 pointer-events-none': disabled }"
  />
</template>

<style>
/*
  Blockly's zelos renderer hardcodes light-mode field colours. Override them
  with daisyUI theme tokens so inputs stay legible in both light and dark.
  Scoped to the workspace element to beat the renderer's class selectors.
*/
.blockly-workspace .blocklyNonEditableField > rect:not(.blocklyDropdownRect),
.blockly-workspace .blocklyEditableField > rect:not(.blocklyDropdownRect) {
  fill: oklch(var(--b2));
}

.blockly-workspace .blocklyNonEditableField > text,
.blockly-workspace .blocklyEditableField > text,
.blockly-workspace .blocklyNonEditableField > g > text,
.blockly-workspace .blocklyEditableField > g > text {
  fill: oklch(var(--bc));
}

/* Blockly dropdowns are appended to the page body, so these are global. */
.blocklyDropDownDiv {
  background-color: oklch(var(--b2));
  border: 1px solid oklch(var(--b3));
  color: oklch(var(--bc));
}

.blocklyDropDownDiv .blocklyMenuItemHighlight {
  background-color: oklch(var(--b3));
}

/* Shadow blocks should not render a mutator icon. */
.blocklyShadow .blocklyIconGroup {
  display: none;
}
</style>
