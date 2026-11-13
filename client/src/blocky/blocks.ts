/**
 * Blocky block catalog: type keys and block shape definitions.
 *
 * Every block is registered by direct assignment to `Blockly.Blocks[type]`,
 * guarded so the module can be evaluated more than once (HMR / re-mount).
 */
import * as Blockly from 'blockly';
import {
  TEXT_COMPOSE_MUTATOR_NAME,
  registerTextComposeMutator,
} from './text';
import {
  getCustomVarOptions,
  getServerConfigOptions,
  getSetVariableOptions,
} from './variables';

export const BLOCK_TYPES = {
  START: 'start_block',
  RUN: 'run_block',
  RUN_COMMAND: 'run_command',
  KEY_VALUE_PAIR: 'key_value_pair',
  KEY_EQUALS_VALUE_PAIR: 'key_equals_value_pair',

  CREATE_FILE: 'create_file',
  REMOVE_FILE: 'remove_file',
  COPY_FILE: 'copy_file',
  MOVE_FILE: 'move_file',
  FIND_REPLACE_IN_FILE: 'find_replace_in_file',
  APPEND_FILE: 'append_file',
  LINE_LITERAL: 'line_literal',

  CREATE_FOLDER: 'create_folder',
  REMOVE_FOLDER: 'remove_folder',
  COPY_FOLDER: 'copy_folder',
  MOVE_FOLDER: 'move_folder',

  CREATE_HEX_FILE: 'create_hex_file',
  HEX_SECTION: 'hex_section',
  UTF16LE_ENCODE: 'utf16le_encode',
  ANSI_ENCODE: 'ansi_encode',

  EDIT_REGISTRY: 'edit_registry',
  DELETE_REGISTRY: 'delete_registry',

  DOWNLOAD_SERVER_CONFIG: 'download_server_config',

  GAMEEXE_VARIABLE: 'gameexe_variable',
  USERNAME_VARIABLE: 'username_variable',
  PORT_VARIABLE: 'port_variable',
  MAXPLAYERS_VARIABLE: 'maxplayers_variable',
  IP_VARIABLE: 'ip_variable',
  GAMEID_VARIABLE: 'gameid_variable',
  GAMENAME_VARIABLE: 'gamename_variable',
  INSTALLPATH_VARIABLE: 'installpath_variable',
  GAMETYPE_VARIABLE: 'gametype_variable',
  GAMEKEY_VARIABLE: 'gamekey_variable',
  QUERYPORT_VARIABLE: 'queryport_variable',

  TEXT_LITERAL: 'text_literal',
  TEXT_COMPOSE: 'text_compose',
  TEXT_COMPOSE_CONTAINER: 'text_compose_container',
  TEXT_COMPOSE_ITEM: 'text_compose_item',

  CUSTOM_VAR_FRAME: 'custom_var_frame',
  DEFINE_CUSTOM_VAR: 'define_custom_var',
  CUSTOM_VARIABLE: 'custom_variable',
  SET_VARIABLE: 'set_variable',
  GET_VARIABLE: 'get_variable',

  GET_OR_START_SERVER: 'get_or_start_server',
  GAME_SERVER_IP: 'game_server_ip',
  GAME_SERVER_PORT: 'game_server_port',
  GAME_SERVER_ADDRESS: 'game_server_address',

  PACKAGE_FILE_VARIABLE: 'package_file_variable',
  PACKAGE_LOCATION_VARIABLE: 'package_location_variable',
  EXTRACT_ARCHIVE: 'extract_archive',
  RUN_INSTALLER: 'run_installer',
  INSTALLER_ARG: 'installer_arg',
  INSTALLER_ARG_STRING: 'installer_arg_string',
} as const;

export type BlockType = (typeof BLOCK_TYPES)[keyof typeof BLOCK_TYPES];

// ── Shared helpers ─────────────────────────────────────────────────────

/** Colours used across the catalog. */
const COLOURS = {
  START: '#6e39f5',
  RUN: '#2ea85a',
  RUN_PARAM: '#227a3f',
  FILE: '#5b93d4',
  LINE: '#3d6fa8',
  FOLDER: '#3da882',
  HEX: '#6c5292',
  HEX_SECTION: '#3d2a55',
  REGISTRY: '#e05252',
  CONFIG: '#e8913a',
  VARIABLE: '#4fb6d8',
  TEXT: '#d7c768',
  CUSTOM_VAR: '#c96a1a',
  AGENT: '#7566c2',
  PACKAGE: '#c87941',
  INSTALLER_ARG: '#a0622e',
} as const;

const HKEY_OPTIONS: Blockly.MenuOption[] = [
  ['HKEY_CURRENT_USER', 'HKEY_CURRENT_USER'],
  ['HKEY_LOCAL_MACHINE', 'HKEY_LOCAL_MACHINE'],
  ['HKEY_CLASSES_ROOT', 'HKEY_CLASSES_ROOT'],
  ['HKEY_USERS', 'HKEY_USERS'],
  ['HKEY_CURRENT_CONFIG', 'HKEY_CURRENT_CONFIG'],
];

/** Auto-created statement children, keyed by parent block type. */
const AUTO_CHILD_SPECS: Record<string, { input: string; child: string }> = {
  [BLOCK_TYPES.CREATE_FILE]: { input: 'LINES', child: BLOCK_TYPES.LINE_LITERAL },
  [BLOCK_TYPES.APPEND_FILE]: { input: 'LINES', child: BLOCK_TYPES.LINE_LITERAL },
  [BLOCK_TYPES.CREATE_HEX_FILE]: { input: 'SECTIONS', child: BLOCK_TYPES.HEX_SECTION },
  [BLOCK_TYPES.CUSTOM_VAR_FRAME]: { input: 'VARS', child: BLOCK_TYPES.DEFINE_CUSTOM_VAR },
};

/** Auto-created default children, mapped to the block that created them. */
const AUTO_CHILDREN = new Map<Blockly.Block, Blockly.Block>();

/**
 * Remove auto-created default children that were displaced by saved children
 * during workspace deserialization. Without this, every load would grow the
 * statement chain by one default child.
 */
export function cleanupAutoChildren(_workspace: Blockly.WorkspaceSvg): void {
  for (const [child, creator] of AUTO_CHILDREN) {
    if (child.isDisposed() || creator.isDisposed()) {
      AUTO_CHILDREN.delete(child);
      continue;
    }
    const spec = AUTO_CHILD_SPECS[creator.type];
    if (!spec) continue;
    const target = creator.getInputTargetBlock(spec.input);
    if (child !== target) {
      child.dispose();
      AUTO_CHILDREN.delete(child);
    }
  }
}

/** Append a String value input, optionally with a default text_compose shadow. */
function addStringInput(
  block: Blockly.Block,
  name: string,
  shadowType: string | null = BLOCK_TYPES.TEXT_COMPOSE,
): Blockly.Input {
  const input = block.appendValueInput(name);
  input.setCheck('String');
  if (shadowType) {
    input.connection?.setShadowState({ type: shadowType });
  }
  return input;
}

/** Create and connect a default statement child (line, hex section, define var). */
function createDefaultStatementChild(
  block: Blockly.Block,
  inputName: string,
  childType: string,
): Blockly.Block | null {
  const input = block.getInput(inputName);
  const connection = input?.connection ?? null;
  if (!connection) return null;
  if (connection.targetBlock()) return null;
  const child = block.workspace.newBlock(childType);
  if (block.rendered && typeof (child as Blockly.BlockSvg).initSvg === 'function') {
    (child as Blockly.BlockSvg).initSvg();
  }
  if (child.previousConnection) {
    connection.connect(child.previousConnection);
  }
  AUTO_CHILDREN.set(child, block);
  return child;
}

/** Walk up the parent chain looking for one of the given block types. */
function findAncestor(block: Blockly.Block, types: readonly string[]): Blockly.Block | null {
  let parent = block.getParent();
  while (parent) {
    if (types.includes(parent.type)) return parent;
    parent = parent.getParent();
  }
  return null;
}

// ── Validation handlers ────────────────────────────────────────────────

function validateLaunchParam(this: Blockly.Block): void {
  const ok = findAncestor(this, [BLOCK_TYPES.RUN]) !== null;
  this.setWarningText(ok ? null : 'This block can only be used inside Run > Launch Params.');
}

function validateLineLiteral(this: Blockly.Block): void {
  const ok = findAncestor(this, [BLOCK_TYPES.CREATE_FILE, BLOCK_TYPES.APPEND_FILE]) !== null;
  this.setWarningText(ok ? null : 'This block can only be used inside Create File or Append to File.');
}

function validateInstallerArg(this: Blockly.Block): void {
  const ok = findAncestor(this, [BLOCK_TYPES.RUN_INSTALLER]) !== null;
  this.setWarningText(ok ? null : 'This block can only be used inside Run Installer.');
}

function autoChildOnChange(this: Blockly.Block, event: Blockly.Events.Abstract): void {
  const spec = AUTO_CHILD_SPECS[this.type];
  if (!spec) return;
  if (event.type !== Blockly.Events.BLOCK_DELETE) return;
  if (!this.getInputTargetBlock(spec.input)) {
    createDefaultStatementChild(this, spec.input, spec.child);
  }
}

let unpluggingNestedText = false;

function textComposeOnChange(this: Blockly.Block, event: Blockly.Events.Abstract): void {
  if (unpluggingNestedText) return;
  if (event.type !== Blockly.Events.BLOCK_MOVE && event.type !== Blockly.Events.BLOCK_CREATE) return;
  unpluggingNestedText = true;
  try {
    for (const input of this.inputList) {
      const target = input.connection?.targetBlock();
      if (target && target.type === BLOCK_TYPES.TEXT_COMPOSE && !target.isShadow()) {
        target.unplug();
      }
    }
  } finally {
    unpluggingNestedText = false;
  }
}

// ── Registration ───────────────────────────────────────────────────────

export function registerBlocks(blockly: typeof Blockly): void {
  // The text_compose mutator must exist before any text_compose block is made.
  registerTextComposeMutator(blockly);

  // ── Flow ────────────────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.START]) {
    blockly.Blocks[BLOCK_TYPES.START] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Start');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.START);
        this.setTooltip('Entry point. Every script starts here.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.RUN]) {
    blockly.Blocks[BLOCK_TYPES.RUN] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Run');
        const gameExe = this.appendValueInput('gameEXE');
        gameExe.setCheck('String');
        gameExe.connection?.setShadowState({ type: BLOCK_TYPES.GAMEEXE_VARIABLE });
        this.appendStatementInput('launchParams').setCheck(BLOCK_TYPES.KEY_VALUE_PAIR);
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.RUN);
        this.setTooltip('Run the game executable with launch parameters.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.RUN_COMMAND]) {
    blockly.Blocks[BLOCK_TYPES.RUN_COMMAND] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Run Command');
        addStringInput(this, 'COMMAND');
        addStringInput(this, 'CWD');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.RUN);
        this.setTooltip('Run a shell command in the given working directory.');
      },
    };
  }

  // ── Launch params ───────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.KEY_VALUE_PAIR]) {
    blockly.Blocks[BLOCK_TYPES.KEY_VALUE_PAIR] = {
      init(this: Blockly.Block) {
        this.appendDummyInput()
          .appendField('Key Value Pair')
          .appendField(new blockly.FieldTextInput('key'), 'KEY');
        addStringInput(this, 'VALUE_INPUT');
        this.setPreviousStatement(true, BLOCK_TYPES.KEY_VALUE_PAIR);
        this.setNextStatement(true, BLOCK_TYPES.KEY_VALUE_PAIR);
        this.setColour(COLOURS.RUN_PARAM);
        this.setTooltip('A launch parameter passed as a key/value pair.');
        validateLaunchParam.call(this);
      },
      onchange: validateLaunchParam,
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR]) {
    blockly.Blocks[BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR] = {
      init(this: Blockly.Block) {
        this.appendDummyInput()
          .appendField('Key=Value Pair')
          .appendField(new blockly.FieldTextInput('key'), 'KEY');
        addStringInput(this, 'VALUE_INPUT');
        this.setPreviousStatement(true, BLOCK_TYPES.KEY_VALUE_PAIR);
        this.setNextStatement(true, BLOCK_TYPES.KEY_VALUE_PAIR);
        this.setColour(COLOURS.RUN_PARAM);
        this.setTooltip('A launch parameter passed as a raw key=value argument.');
        validateLaunchParam.call(this);
      },
      onchange: validateLaunchParam,
    };
  }

  // ── File ────────────────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.CREATE_FILE]) {
    blockly.Blocks[BLOCK_TYPES.CREATE_FILE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Create File');
        addStringInput(this, 'PATH');
        addStringInput(this, 'NAME');
        this.appendStatementInput('LINES').setCheck(BLOCK_TYPES.LINE_LITERAL);
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FILE);
        this.setTooltip('Create a file with the given lines.');
        createDefaultStatementChild(this, 'LINES', BLOCK_TYPES.LINE_LITERAL);
      },
      onchange: autoChildOnChange,
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.REMOVE_FILE]) {
    blockly.Blocks[BLOCK_TYPES.REMOVE_FILE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Remove File');
        addStringInput(this, 'PATH');
        addStringInput(this, 'NAME');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FILE);
        this.setTooltip('Delete a file.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.COPY_FILE]) {
    blockly.Blocks[BLOCK_TYPES.COPY_FILE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Copy File');
        addStringInput(this, 'SRC_PATH');
        addStringInput(this, 'SRC_NAME');
        addStringInput(this, 'DEST_PATH');
        addStringInput(this, 'DEST_NAME');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FILE);
        this.setTooltip('Copy a file from one location to another.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.MOVE_FILE]) {
    blockly.Blocks[BLOCK_TYPES.MOVE_FILE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Move File');
        addStringInput(this, 'SRC_PATH');
        addStringInput(this, 'SRC_NAME');
        addStringInput(this, 'DEST_PATH');
        addStringInput(this, 'DEST_NAME');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FILE);
        this.setTooltip('Move a file from one location to another.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.FIND_REPLACE_IN_FILE]) {
    blockly.Blocks[BLOCK_TYPES.FIND_REPLACE_IN_FILE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Find & Replace in File');
        addStringInput(this, 'PATH');
        addStringInput(this, 'FILENAME');
        addStringInput(this, 'KEY');
        addStringInput(this, 'VALUE');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FILE);
        this.setTooltip('Find and replace text inside a file.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.APPEND_FILE]) {
    blockly.Blocks[BLOCK_TYPES.APPEND_FILE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Append to File');
        addStringInput(this, 'PATH');
        addStringInput(this, 'NAME');
        this.appendStatementInput('LINES').setCheck(BLOCK_TYPES.LINE_LITERAL);
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FILE);
        this.setTooltip('Append lines to an existing file.');
        createDefaultStatementChild(this, 'LINES', BLOCK_TYPES.LINE_LITERAL);
      },
      onchange: autoChildOnChange,
    };
  }

  // ── Lines ───────────────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.LINE_LITERAL]) {
    blockly.Blocks[BLOCK_TYPES.LINE_LITERAL] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Line');
        addStringInput(this, 'VALUE_INPUT');
        this.setPreviousStatement(true, BLOCK_TYPES.LINE_LITERAL);
        this.setNextStatement(true, BLOCK_TYPES.LINE_LITERAL);
        this.setColour(COLOURS.LINE);
        this.setTooltip('A single line of text in a file.');
        validateLineLiteral.call(this);
      },
      onchange: validateLineLiteral,
    };
  }

  // ── Folder ──────────────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.CREATE_FOLDER]) {
    blockly.Blocks[BLOCK_TYPES.CREATE_FOLDER] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Create Folder');
        addStringInput(this, 'PATH');
        addStringInput(this, 'NAME');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FOLDER);
        this.setTooltip('Create a folder.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.REMOVE_FOLDER]) {
    blockly.Blocks[BLOCK_TYPES.REMOVE_FOLDER] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Remove Folder');
        addStringInput(this, 'PATH');
        addStringInput(this, 'NAME');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FOLDER);
        this.setTooltip('Delete a folder.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.COPY_FOLDER]) {
    blockly.Blocks[BLOCK_TYPES.COPY_FOLDER] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Copy Folder');
        addStringInput(this, 'SRC_PATH');
        addStringInput(this, 'SRC_NAME');
        addStringInput(this, 'DEST_PATH');
        addStringInput(this, 'DEST_NAME');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FOLDER);
        this.setTooltip('Copy a folder from one location to another.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.MOVE_FOLDER]) {
    blockly.Blocks[BLOCK_TYPES.MOVE_FOLDER] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Move Folder');
        addStringInput(this, 'SRC_PATH');
        addStringInput(this, 'SRC_NAME');
        addStringInput(this, 'DEST_PATH');
        addStringInput(this, 'DEST_NAME');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.FOLDER);
        this.setTooltip('Move a folder from one location to another.');
      },
    };
  }

  // ── Hex / encoding ──────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.CREATE_HEX_FILE]) {
    blockly.Blocks[BLOCK_TYPES.CREATE_HEX_FILE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Create Hex File');
        addStringInput(this, 'PATH');
        addStringInput(this, 'NAME');
        this.appendDummyInput()
          .appendField('Buffer Size')
          .appendField(new blockly.FieldNumber(65536, 1), 'BUFFER_SIZE');
        this.appendStatementInput('SECTIONS').setCheck(BLOCK_TYPES.HEX_SECTION);
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.HEX);
        this.setTooltip('Create a binary file from hex sections.');
        createDefaultStatementChild(this, 'SECTIONS', BLOCK_TYPES.HEX_SECTION);
      },
      onchange: autoChildOnChange,
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.HEX_SECTION]) {
    blockly.Blocks[BLOCK_TYPES.HEX_SECTION] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Hex Section');
        addStringInput(this, 'ADDRESS');
        addStringInput(this, 'DATA');
        this.setPreviousStatement(true, BLOCK_TYPES.HEX_SECTION);
        this.setNextStatement(true, BLOCK_TYPES.HEX_SECTION);
        this.setColour(COLOURS.HEX_SECTION);
        this.setTooltip('A hex address/data pair.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.UTF16LE_ENCODE]) {
    blockly.Blocks[BLOCK_TYPES.UTF16LE_ENCODE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('UTF-16LE');
        addStringInput(this, 'TEXT');
        this.setOutput(true, 'String');
        this.setColour(COLOURS.HEX);
        this.setTooltip('Encode text as UTF-16LE.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.ANSI_ENCODE]) {
    blockly.Blocks[BLOCK_TYPES.ANSI_ENCODE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('ANSI');
        addStringInput(this, 'TEXT');
        this.setOutput(true, 'String');
        this.setColour(COLOURS.HEX);
        this.setTooltip('Encode text as ANSI.');
      },
    };
  }

  // ── Registry ────────────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.EDIT_REGISTRY]) {
    blockly.Blocks[BLOCK_TYPES.EDIT_REGISTRY] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Update Registry');
        this.appendDummyInput().appendField(new blockly.FieldDropdown(HKEY_OPTIONS), 'HKEY');
        addStringInput(this, 'PATH');
        addStringInput(this, 'NAME');
        addStringInput(this, 'DATA');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.REGISTRY);
        this.setTooltip('Create or update a Windows registry value.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.DELETE_REGISTRY]) {
    blockly.Blocks[BLOCK_TYPES.DELETE_REGISTRY] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Delete Registry');
        this.appendDummyInput().appendField(new blockly.FieldDropdown(HKEY_OPTIONS), 'HKEY');
        addStringInput(this, 'PATH');
        addStringInput(this, 'NAME');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.REGISTRY);
        this.setTooltip('Delete a Windows registry value.');
      },
    };
  }

  // ── Configs ─────────────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.DOWNLOAD_SERVER_CONFIG]) {
    blockly.Blocks[BLOCK_TYPES.DOWNLOAD_SERVER_CONFIG] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Download Config');
        this.appendDummyInput().appendField(
          new blockly.FieldDropdown(function (this: Blockly.FieldDropdown) {
            return getServerConfigOptions(this);
          }),
          'CONFIG_NAME',
        );
        addStringInput(this, 'DEST_PATH');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.CONFIG);
        this.setTooltip('Download a server config file.');
      },
    };
  }

  // ── Variables ───────────────────────────────────────────────────────
  const variableBlocks: Array<{ type: string; label: string; tooltip: string }> = [
    { type: BLOCK_TYPES.GAMEEXE_VARIABLE, label: 'game executable', tooltip: 'The game server executable path.' },
    { type: BLOCK_TYPES.USERNAME_VARIABLE, label: 'username', tooltip: 'The LAN username.' },
    { type: BLOCK_TYPES.PORT_VARIABLE, label: 'port', tooltip: 'The server port.' },
    { type: BLOCK_TYPES.MAXPLAYERS_VARIABLE, label: 'max players', tooltip: 'The maximum player count.' },
    { type: BLOCK_TYPES.IP_VARIABLE, label: 'ip address', tooltip: 'The server IP address.' },
    { type: BLOCK_TYPES.GAMEID_VARIABLE, label: 'game id', tooltip: 'The game ID.' },
    { type: BLOCK_TYPES.GAMENAME_VARIABLE, label: 'game name', tooltip: 'The game display name.' },
    { type: BLOCK_TYPES.INSTALLPATH_VARIABLE, label: 'install path', tooltip: 'The install directory.' },
    { type: BLOCK_TYPES.GAMETYPE_VARIABLE, label: 'game type', tooltip: 'The game platform/type.' },
    { type: BLOCK_TYPES.GAMEKEY_VARIABLE, label: 'game key', tooltip: 'The game CD key.' },
    { type: BLOCK_TYPES.QUERYPORT_VARIABLE, label: 'query port', tooltip: 'The query/health port.' },
  ];
  for (const spec of variableBlocks) {
    if (blockly.Blocks[spec.type]) continue;
    blockly.Blocks[spec.type] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField(spec.label);
        this.setOutput(true, 'String');
        this.setColour(COLOURS.VARIABLE);
        this.setTooltip(spec.tooltip);
      },
    };
  }

  // ── Text ────────────────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.TEXT_LITERAL]) {
    blockly.Blocks[BLOCK_TYPES.TEXT_LITERAL] = {
      init(this: Blockly.Block) {
        this.appendDummyInput()
          .appendField('Text')
          .appendField(new blockly.FieldTextInput(''), 'VALUE');
        this.setOutput(true, 'String');
        this.setColour(COLOURS.TEXT);
        this.setTooltip('A literal piece of text.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE]) {
    blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Text');
        this.setOutput(true, 'String');
        this.setColour(COLOURS.TEXT);
        this.setTooltip('Compose text from multiple parts.');
        blockly.Extensions.apply(TEXT_COMPOSE_MUTATOR_NAME, this, true);
      },
      onchange: textComposeOnChange,
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE_CONTAINER]) {
    blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE_CONTAINER] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Text parts');
        this.appendStatementInput('STACK');
        this.setColour(COLOURS.TEXT);
        this.setTooltip('Container for text parts (mutator only).');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE_ITEM]) {
    blockly.Blocks[BLOCK_TYPES.TEXT_COMPOSE_ITEM] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('part');
        this.appendValueInput('VALUE_INPUT').setCheck('String');
        this.setPreviousStatement(true);
        this.setNextStatement(true);
        this.setColour(COLOURS.TEXT);
        this.setTooltip('A text part (mutator only).');
      },
    };
  }

  // ── Custom variables ─────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.CUSTOM_VAR_FRAME]) {
    blockly.Blocks[BLOCK_TYPES.CUSTOM_VAR_FRAME] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Custom Variables');
        this.appendStatementInput('VARS').setCheck('CUSTOM_VAR_DEF');
        this.setColour(COLOURS.CUSTOM_VAR);
        this.setTooltip('Define custom variables.');
        createDefaultStatementChild(this, 'VARS', BLOCK_TYPES.DEFINE_CUSTOM_VAR);
      },
      onchange: autoChildOnChange,
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.DEFINE_CUSTOM_VAR]) {
    blockly.Blocks[BLOCK_TYPES.DEFINE_CUSTOM_VAR] = {
      init(this: Blockly.Block) {
        this.appendDummyInput()
          .appendField('Custom')
          .appendField(new blockly.FieldTextInput('MY_VAR'), 'VAR_NAME')
          .appendField('=');
        addStringInput(this, 'VALUE');
        this.setPreviousStatement(true, 'CUSTOM_VAR_DEF');
        this.setNextStatement(true, 'CUSTOM_VAR_DEF');
        this.setColour(COLOURS.CUSTOM_VAR);
        this.setTooltip('Define a custom variable.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.CUSTOM_VARIABLE]) {
    blockly.Blocks[BLOCK_TYPES.CUSTOM_VARIABLE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField(
          new blockly.FieldDropdown(function (this: Blockly.FieldDropdown) {
            return getCustomVarOptions(this);
          }),
          'VAR_NAME',
        );
        this.setOutput(true, 'String');
        this.setColour(COLOURS.CUSTOM_VAR);
        this.setTooltip('Reference a custom variable.');
      },
      saveExtraState(this: Blockly.Block): { varName: string } {
        return { varName: String(this.getFieldValue('VAR_NAME') ?? '') };
      },
      loadExtraState(this: Blockly.Block, state: { varName?: string } | null): void {
        (this as unknown as { _pendingVarName?: string })._pendingVarName = state?.varName ?? '';
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.SET_VARIABLE]) {
    blockly.Blocks[BLOCK_TYPES.SET_VARIABLE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput()
          .appendField('set')
          .appendField(new blockly.FieldTextInput('MY_VAR'), 'VAR_NAME')
          .appendField('=');
        addStringInput(this, 'VALUE');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.CUSTOM_VAR);
        this.setTooltip('Set a custom variable.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.GET_VARIABLE]) {
    blockly.Blocks[BLOCK_TYPES.GET_VARIABLE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput()
          .appendField('get')
          .appendField(
            new blockly.FieldDropdown(function (this: Blockly.FieldDropdown) {
              return getSetVariableOptions(this);
            }),
            'VAR_NAME',
          );
        this.setOutput(true, 'String');
        this.setColour(COLOURS.CUSTOM_VAR);
        this.setTooltip('Get a custom variable.');
      },
      saveExtraState(this: Blockly.Block): { varName: string } {
        return { varName: String(this.getFieldValue('VAR_NAME') ?? '') };
      },
      loadExtraState(this: Blockly.Block, state: { varName?: string } | null): void {
        (this as unknown as { _pendingVarName?: string })._pendingVarName = state?.varName ?? '';
      },
    };
  }

  // ── Agent / server ──────────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.GET_OR_START_SERVER]) {
    blockly.Blocks[BLOCK_TYPES.GET_OR_START_SERVER] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Get or Start Server');
        this.appendStatementInput('DO').appendField('then').setCheck('COMMAND');
        this.appendStatementInput('FALLBACK').appendField('fallback').setCheck('COMMAND');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.AGENT);
        this.setTooltip('Get a running server or start one, with a fallback.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.GAME_SERVER_IP]) {
    blockly.Blocks[BLOCK_TYPES.GAME_SERVER_IP] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('game server ip');
        this.setOutput(true, 'String');
        this.setColour(COLOURS.AGENT);
        this.setTooltip('The game server IP address.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.GAME_SERVER_PORT]) {
    blockly.Blocks[BLOCK_TYPES.GAME_SERVER_PORT] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('game server port');
        this.setOutput(true, 'String');
        this.setColour(COLOURS.AGENT);
        this.setTooltip('The game server port.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.GAME_SERVER_ADDRESS]) {
    blockly.Blocks[BLOCK_TYPES.GAME_SERVER_ADDRESS] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('game server address');
        this.setOutput(true, 'String');
        this.setColour(COLOURS.AGENT);
        this.setTooltip('The game server IP and port.');
      },
    };
  }

  // ── Packages / installer ────────────────────────────────────────────
  if (!blockly.Blocks[BLOCK_TYPES.PACKAGE_FILE_VARIABLE]) {
    blockly.Blocks[BLOCK_TYPES.PACKAGE_FILE_VARIABLE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('package file');
        this.setOutput(true, 'String');
        this.setColour(COLOURS.PACKAGE);
        this.setTooltip('The downloaded installer full path.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.PACKAGE_LOCATION_VARIABLE]) {
    blockly.Blocks[BLOCK_TYPES.PACKAGE_LOCATION_VARIABLE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('package location');
        this.setOutput(true, 'String');
        this.setColour(COLOURS.PACKAGE);
        this.setTooltip('The download directory.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.EXTRACT_ARCHIVE]) {
    blockly.Blocks[BLOCK_TYPES.EXTRACT_ARCHIVE] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Extract Archive');
        addStringInput(this, 'SRC_PATH');
        addStringInput(this, 'SRC_NAME');
        addStringInput(this, 'DEST_PATH');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.PACKAGE);
        this.setTooltip('Extract an archive to a destination directory.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.RUN_INSTALLER]) {
    blockly.Blocks[BLOCK_TYPES.RUN_INSTALLER] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Run Installer');
        addStringInput(this, 'PATH');
        addStringInput(this, 'NAME');
        this.appendStatementInput('args').setCheck('INSTALLER_ARG_ITEM');
        this.setPreviousStatement(true, 'COMMAND');
        this.setNextStatement(true, 'COMMAND');
        this.setColour(COLOURS.PACKAGE);
        this.setTooltip('Run an installer with arguments.');
      },
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.INSTALLER_ARG]) {
    blockly.Blocks[BLOCK_TYPES.INSTALLER_ARG] = {
      init(this: Blockly.Block) {
        this.appendDummyInput()
          .appendField('Arg')
          .appendField(new blockly.FieldTextInput('/S'), 'KEY');
        addStringInput(this, 'VALUE_INPUT');
        this.setPreviousStatement(true, 'INSTALLER_ARG_ITEM');
        this.setNextStatement(true, 'INSTALLER_ARG_ITEM');
        this.setColour(COLOURS.INSTALLER_ARG);
        this.setTooltip('An installer argument passed as a key/value pair.');
        validateInstallerArg.call(this);
      },
      onchange: validateInstallerArg,
    };
  }

  if (!blockly.Blocks[BLOCK_TYPES.INSTALLER_ARG_STRING]) {
    blockly.Blocks[BLOCK_TYPES.INSTALLER_ARG_STRING] = {
      init(this: Blockly.Block) {
        this.appendDummyInput().appendField('Arg (string)');
        addStringInput(this, 'VALUE_INPUT');
        this.setPreviousStatement(true, 'INSTALLER_ARG_ITEM');
        this.setNextStatement(true, 'INSTALLER_ARG_ITEM');
        this.setColour(COLOURS.INSTALLER_ARG);
        this.setTooltip('An installer argument passed as a plain string.');
        validateInstallerArg.call(this);
      },
      onchange: validateInstallerArg,
    };
  }
}
