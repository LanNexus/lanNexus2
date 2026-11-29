<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import type { ServerConfig, ServerLibraryFile } from '../blocky';

const BlocklyEditor = defineAsyncComponent(() => import('./BlocklyEditor.vue'));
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

function savedWorkspace(state: Record<string, unknown> | null | undefined) {
  const blocks = state?.blocks as { blocks?: unknown } | undefined;
  return Array.isArray(blocks?.blocks) && blocks.blocks.length ? state : null;
}

const previews = computed(() => scripts.filter(({ key }) => key !== 'join' || props.includeJoin).map(({ key, workspace, label }) => ({
  key,
  label,
  workspace: savedWorkspace(props.record[workspace]),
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
          <div class="flex items-center justify-between px-4 py-2 bg-base-200 border-b border-base-300">
            <span class="text-sm font-medium">{{ preview.label }}</span>
            <span v-if="preview.workspace" class="text-xs opacity-50">Read-only Blockly</span>
            <span v-else-if="preview.hasCode" class="text-xs opacity-50">Saved as JavaScript only</span>
            <span v-else class="text-xs opacity-50">Uses built-in agent default</span>
          </div>
          <BlocklyEditor
            v-if="preview.workspace"
            :model-value="preview.workspace"
            :server-configs="serverConfigs"
            :server-config-fields="serverConfigFields"
            :server-library-files="serverLibraryFiles"
            read-only
          />
        </div>
      </div>
    </div>
  </div>
</template>
