/**
 * Blocky block catalog: public entry point.
 *
 * Call ensureRegistered() once per page before creating a workspace.
 */
import * as Blockly from 'blockly';
import { registerBlocks } from './blocks';
import { registerGenerators, jsGenerator } from './generators';

let registered = false;

/** Register all Blocky blocks and generators exactly once. */
export function ensureRegistered(): void {
  if (registered) return;
  registerBlocks(Blockly);
  registerGenerators(jsGenerator);
  registered = true;
}

export * from './types';
export * from './blocks';
export * from './generators';
export * from './toolboxes';
export * from './text';
export * from './variables';
export * from './workspace';
export * from './default-server-configs';
