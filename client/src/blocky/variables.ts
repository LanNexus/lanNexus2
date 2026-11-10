/**
 * Server config registry and dynamic variable dropdowns.
 *
 * Block type strings are written literally here so this module does not need
 * to import blocks.ts (which imports the dropdown generators at block-creation
 * time). That keeps the module graph acyclic.
 */
import * as Blockly from 'blockly';
import type { ServerConfig } from './types';

const CUSTOM_VARIABLE_TYPE = 'custom_variable';
const GET_VARIABLE_TYPE = 'get_variable';
const SET_VARIABLE_TYPE = 'set_variable';
const CUSTOM_VAR_FRAME_TYPE = 'custom_var_frame';
const DEFINE_CUSTOM_VAR_TYPE = 'define_custom_var';

let serverConfigs: ServerConfig[] = [];

/** Replace the module-level server config list (used by the download block). */
export function setServerConfigs(configs: ServerConfig[]): void {
  serverConfigs = configs.map((config) => ({ name: config.name, url: config.url }));
}

/** Find a server config by name. */
export function findServerConfig(name: string): ServerConfig | null {
  return serverConfigs.find((config) => config.name === name) ?? null;
}

/** Dropdown options for the download_server_config block. */
export function getServerConfigOptions(_field: Blockly.FieldDropdown): Blockly.MenuOption[] {
  if (serverConfigs.length === 0) {
    return [['No configs available', '']];
  }
  return serverConfigs.map((config) => [config.name, config.name] as Blockly.MenuOption);
}

function getWorkspace(field: Blockly.FieldDropdown): Blockly.Workspace | null {
  const block = field.getSourceBlock();
  if (!block) return null;
  return block.workspace;
}

/**
 * Dropdown options for custom_variable: every define_custom_var block nested
 * inside a custom_var_frame, keyed by the define block's ID.
 */
export function getCustomVarOptions(field: Blockly.FieldDropdown): Blockly.MenuOption[] {
  const workspace = getWorkspace(field);
  if (!workspace) return [['No custom variables', '']];
  const options: Blockly.MenuOption[] = [];
  for (const frame of workspace.getBlocksByType(CUSTOM_VAR_FRAME_TYPE, false)) {
    let define = frame.getInputTargetBlock('VARS');
    while (define) {
      if (!define.isInsertionMarker() && define.type === DEFINE_CUSTOM_VAR_TYPE) {
        const name = String(define.getFieldValue('VAR_NAME') ?? '') || 'MY_VAR';
        options.push([name, define.id]);
      }
      define = define.getNextBlock();
    }
  }
  return options.length > 0 ? options : [['No custom variables', '']];
}

/**
 * Dropdown options for get_variable: every set_variable block in the
 * workspace, keyed by the set block's ID.
 */
export function getSetVariableOptions(field: Blockly.FieldDropdown): Blockly.MenuOption[] {
  const workspace = getWorkspace(field);
  if (!workspace) return [['No variables', '']];
  const options: Blockly.MenuOption[] = [];
  for (const setBlock of workspace.getBlocksByType(SET_VARIABLE_TYPE, false)) {
    const name = String(setBlock.getFieldValue('VAR_NAME') ?? '') || 'MY_VAR';
    options.push([name, setBlock.id]);
  }
  return options.length > 0 ? options : [['No variables', '']];
}

/**
 * Refresh the cached options on every dynamic variable dropdown so the closed
 * display reflects the current workspace. Dynamic dropdowns regenerate their
 * options when opened, so this only matters for the selected-option text.
 */
export function refreshVariableDropdowns(workspace: Blockly.WorkspaceSvg): void {
  for (const block of workspace.getAllBlocks(false)) {
    if (block.type !== CUSTOM_VARIABLE_TYPE && block.type !== GET_VARIABLE_TYPE) continue;
    const field = block.getField('VAR_NAME');
    if (!(field instanceof Blockly.FieldDropdown)) continue;
    const options = field.getOptions(false);
    const current = field.getValue();
    const isValid = options.some((option) => Array.isArray(option) && option[1] === current);
    if (isValid) {
      field.setValue(current, false);
    } else {
      const first = options.find((option) => Array.isArray(option));
      if (first && Array.isArray(first)) {
        field.setValue(first[1], false);
      }
    }
  }
}

/**
 * Apply dropdown values that were saved in extra state but could not be set
 * during deserialization (the referenced blocks were not loaded yet).
 */
export function restorePendingVariableSelections(workspace: Blockly.WorkspaceSvg): void {
  for (const block of workspace.getAllBlocks(false)) {
    if (block.type !== CUSTOM_VARIABLE_TYPE && block.type !== GET_VARIABLE_TYPE) continue;
    const holder = block as unknown as { _pendingVarName?: string };
    const pending = holder._pendingVarName;
    if (!pending) continue;
    const field = block.getField('VAR_NAME');
    if (field instanceof Blockly.FieldDropdown) {
      field.getOptions(false);
      field.setValue(pending, false);
    }
    delete holder._pendingVarName;
  }
}
