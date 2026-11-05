<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue';
import * as Blockly from 'blockly';

const props = defineProps<{
  /** Existing workspace state (serialized JSON) to load */
  modelValue?: Record<string, unknown>;
  /** Whether the editor is disabled */
  disabled?: boolean;
}>();

const emit = defineEmits<{
  /** Emits generated JS code + serialized workspace state (JSON) */
  change: [code: string, state: Record<string, unknown>];
}>();

const workspaceDiv = ref<HTMLDivElement | null>(null);
let workspace: Blockly.WorkspaceSvg | null = null;

// ── Custom block definitions ──────────────────────────────────────────

const BLOCK_DEFINITIONS: Record<string, object> = {
  // Download a file from URL
  game_download: {
    type: 'game_download',
    message0: 'download %1 to %2',
    args0: [
      { type: 'field_input', name: 'URL', text: 'https://example.com/game.tar.gz' },
      { type: 'field_input', name: 'DEST', text: '/opt/game-servers/' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#2563eb',
    tooltip: 'Download an archive from a URL to a destination path.',
  },

  // Extract an archive
  game_extract: {
    type: 'game_extract',
    message0: 'extract %1 to %2',
    args0: [
      { type: 'field_input', name: 'PATH', text: '/opt/game-servers/game.tar.gz' },
      { type: 'field_input', name: 'DEST', text: '/opt/game-servers/' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#3b82f6',
    tooltip: 'Extract an archive (tar, zip) to a destination directory.',
  },

  // Write a config file
  game_write_config: {
    type: 'game_write_config',
    message0: 'write config to %1',
    args0: [
      { type: 'field_input', name: 'PATH', text: '/opt/game-servers/server.cfg' },
    ],
    message1: 'content %1',
    args1: [
      { type: 'field_input', name: 'CONTENT', text: 'port=25565\\nmax-players=20' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#7c3aed',
    tooltip: 'Write a configuration file with the given content.',
  },

  // Set permissions
  game_chmod: {
    type: 'game_chmod',
    message0: 'chmod %1 on %2',
    args0: [
      { type: 'field_input', name: 'MODE', text: '+x' },
      { type: 'field_input', name: 'PATH', text: '/opt/game-servers/run.sh' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#6366f1',
    tooltip: 'Set file permissions (chmod).',
  },

  // Run a command
  game_exec: {
    type: 'game_exec',
    message0: 'run command %1',
    args0: [
      { type: 'field_input', name: 'CMD', text: 'echo "hello"' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#059669',
    tooltip: 'Execute a shell command.',
  },

  // Launch the game server
  game_launch: {
    type: 'game_launch',
    message0: 'launch %1 on port %2',
    args0: [
      { type: 'field_input', name: 'EXEC', text: './srcds_run' },
      { type: 'field_input', name: 'PORT', text: '27015' },
    ],
    message1: 'max players %1',
    args1: [
      { type: 'field_input', name: 'MAX', text: '20' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#16a34a',
    tooltip: 'Launch the game server executable with port and max players.',
  },

  // Kill by PID
  game_kill_pid: {
    type: 'game_kill_pid',
    message0: 'kill PID %1',
    args0: [
      { type: 'field_input', name: 'PID', text: '12345' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#dc2626',
    tooltip: 'Send SIGTERM to a process by PID.',
  },

  // Kill by name
  game_kill_name: {
    type: 'game_kill_name',
    message0: 'kill process named %1',
    args0: [
      { type: 'field_input', name: 'NAME', text: 'srcds_run' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#ef4444',
    tooltip: 'Kill a process by executable name (pkill).',
  },

  // HTTP health query
  game_query: {
    type: 'game_query',
    message0: 'query health on port %1',
    args0: [
      { type: 'field_input', name: 'PORT', text: '27015' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#0891b2',
    tooltip: 'Query the game server health via HTTP.',
  },

  // Delete directory
  game_cleanup: {
    type: 'game_cleanup',
    message0: 'delete directory %1',
    args0: [
      { type: 'field_input', name: 'PATH', text: '/opt/game-servers/' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#b91c1c',
    tooltip: 'Recursively delete a directory and all its contents.',
  },

  // Log message
  game_log: {
    type: 'game_log',
    message0: 'log %1',
    args0: [
      { type: 'field_input', name: 'MSG', text: 'Server starting...' },
    ],
    previousStatement: null,
    nextStatement: null,
    colour: '#6b7280',
    tooltip: 'Print a log message.',
  },

  // Variable: game_server_id
  var_server_id: {
    type: 'var_server_id',
    message0: 'server_id',
    output: null,
    colour: '#f59e0b',
    tooltip: 'The game server instance ID.',
  },

  // Variable: server_port
  var_server_port: {
    type: 'var_server_port',
    message0: 'server_port',
    output: null,
    colour: '#f59e0b',
    tooltip: 'The game connection port.',
  },

  // Variable: query_port
  var_query_port: {
    type: 'var_query_port',
    message0: 'query_port',
    output: null,
    colour: '#f59e0b',
    tooltip: 'The query/health port.',
  },

  // Variable: executable
  var_executable: {
    type: 'var_executable',
    message0: 'executable',
    output: null,
    colour: '#f59e0b',
    tooltip: 'The game server executable name.',
  },

  // Variable: archive_url
  var_archive_url: {
    type: 'var_archive_url',
    message0: 'archive_url',
    output: null,
    colour: '#f59e0b',
    tooltip: 'The URL of the game archive.',
  },
};

// ── JS code generator ─────────────────────────────────────────────────

// Precedence for value blocks (same as Blockly's ORDER_ATOMIC)
const ORDER = 0;

function generateJs(block: Blockly.Block): string | [string, number] | null {
  switch (block.type) {
    case 'game_download': {
      const url = block.getFieldValue('URL') || '';
      const dest = block.getFieldValue('DEST') || '';
      return `await sh(\`curl -fsSL '${url}' -o '${dest}'\`)`;
    }
    case 'game_extract': {
      const path = block.getFieldValue('PATH') || '';
      const dest = block.getFieldValue('DEST') || '';
      return `await sh(\`tar -xzf '${path}' -C '${dest}'\`)`;
    }
    case 'game_write_config': {
      const path = block.getFieldValue('PATH') || '';
      const content = block.getFieldValue('CONTENT') || '';
      const escaped = JSON.stringify(content);
      return `await writeFile('${path}', ${escaped})`;
    }
    case 'game_chmod': {
      const mode = block.getFieldValue('MODE') || '';
      const path = block.getFieldValue('PATH') || '';
      return `await sh(\`chmod ${mode} '${path}'\`)`;
    }
    case 'game_exec': {
      const cmd = block.getFieldValue('CMD') || '';
      return `await sh(\`${cmd}\`)`;
    }
    case 'game_launch': {
      const exec = block.getFieldValue('EXEC') || '';
      const port = block.getFieldValue('PORT') || '';
      const max = block.getFieldValue('MAX') || '20';
      return `await launch('${exec}', { port: ${port}, maxPlayers: ${max} })`;
    }
    case 'game_kill_pid': {
      const pid = block.getFieldValue('PID') || '0';
      return `process.kill(${pid}, 'SIGTERM')`;
    }
    case 'game_kill_name': {
      const name = block.getFieldValue('NAME') || '';
      return `await sh(\`pkill -f '${name}'\`)`;
    }
    case 'game_query': {
      const port = block.getFieldValue('PORT') || '';
      return `await queryHealth(${port})`;
    }
    case 'game_cleanup': {
      const path = block.getFieldValue('PATH') || '';
      return `await sh(\`rm -rf '${path}'\`)`;
    }
    case 'game_log': {
      const msg = block.getFieldValue('MSG') || '';
      return `console.log('${msg}')`;
    }
    // Value blocks return [code, precedence]
    case 'var_server_id':
      return ['game_server_id', ORDER];
    case 'var_server_port':
      return ['server_port', ORDER];
    case 'var_query_port':
      return ['query_port', ORDER];
    case 'var_executable':
      return ['executable', ORDER];
    case 'var_archive_url':
      return ['archive_url', ORDER];
    default:
      return null;
  }
}

// ── Toolbox XML ────────────────────────────────────────────────────────

const TOOLBOX_XML = `
<xml id="toolbox" style="display: none">
  <category name="Files" colour="#3b82f6">
    <block type="game_download"></block>
    <block type="game_extract"></block>
    <block type="game_write_config"></block>
    <block type="game_chmod"></block>
    <block type="game_cleanup"></block>
  </category>
  <category name="Process" colour="#16a34a">
    <block type="game_exec"></block>
    <block type="game_launch"></block>
    <block type="game_kill_pid"></block>
    <block type="game_kill_name"></block>
  </category>
  <category name="Query" colour="#0891b2">
    <block type="game_query"></block>
  </category>
  <category name="Utils" colour="#6b7280">
    <block type="game_log"></block>
  </category>
  <category name="Variables" colour="#f59e0b" custom="VARIABLE">
    <block type="var_server_id"></block>
    <block type="var_server_port"></block>
    <block type="var_query_port"></block>
    <block type="var_executable"></block>
    <block type="var_archive_url"></block>
  </category>
</xml>
`;

// ── Workspace lifecycle ────────────────────────────────────────────────

function initWorkspace() {
  if (!workspaceDiv.value) return;

  // Define custom blocks (only once — guard against HMR / re-mount)
  if (!Blockly.Blocks?.['game_download']) {
    Blockly.defineBlocksWithJsonArray(Object.values(BLOCK_DEFINITIONS));
  }

  // Create JS generator
  const generator = new Blockly.Generator('GameScript');
  generator.INDENT = '  ';
  // Register code generators for each block type
  for (const type of Object.keys(BLOCK_DEFINITIONS)) {
    generator.forBlock[type] = (block: Blockly.Block) => generateJs(block);
  }

  // Create workspace
  workspace = Blockly.inject(workspaceDiv.value, {
    toolbox: TOOLBOX_XML,
    grid: { spacing: 20, length: 3, colour: '#ccc', snap: true },
    zoom: { controls: true, wheel: true, startScale: 0.9 },
    trashcan: true,
    renderer: 'zelos',
    theme: Blockly.Themes.Classic,
  });

  // Load existing workspace state from JSON
  if (props.modelValue) {
    try {
      Blockly.serialization.workspaces.load(props.modelValue, workspace);
    } catch {
      // invalid state — start fresh
    }
  }

  // Listen for changes
  workspace.addChangeListener(() => {
    if (!workspace) return;
    // Serialize workspace to JSON state
    const state = Blockly.serialization.workspaces.save(workspace);
    // Generate JS from workspace
    const jsCode = generator.workspaceToCode(workspace);
    emit('change', jsCode, state);
  });
}

function getState(): Record<string, unknown> {
  if (!workspace) return {};
  return Blockly.serialization.workspaces.save(workspace);
}

onMounted(() => {
  // Wait one tick so the div has dimensions before Blockly injects
  nextTick(() => initWorkspace());
});

onBeforeUnmount(() => {
  if (workspace) {
    workspace.dispose();
    workspace = null;
  }
});

// Expose for parent
defineExpose({ getState });
</script>

<template>
  <div
    ref="workspaceDiv"
    class="w-full h-[400px] border border-base-300 rounded-lg"
    :class="{ 'opacity-50 pointer-events-none': disabled }"
  />
</template>
