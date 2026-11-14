/**
 * Workspace-state migrations.
 *
 * Blockly's JSON deserializer throws (MissingConnection / MissingBlockType)
 * when saved state references inputs or block types that no longer exist.
 * The editor catches that and clears the workspace, which silently wipes a
 * saved script. Migrations rewrite stale state before load so old scripts
 * keep working.
 */
import { BLOCK_TYPES } from './blocks';

/** Serialized block JSON shape (only the parts migrations touch). */
interface BlockState {
  type?: string;
  inputs?: Record<string, { shadow?: BlockState; block?: BlockState } | undefined>;
  next?: { shadow?: BlockState; block?: BlockState };
  [key: string]: unknown;
}

interface WorkspaceState {
  blocks?: { blocks?: BlockState[] };
  [key: string]: unknown;
}

/**
 * Input renames per block type, applied oldest-first. Add an entry here when
 * a block's value inputs are renamed so saved workspaces migrate on load.
 */
const INPUT_RENAMES: Record<string, ReadonlyArray<readonly [string, string]>> = {
  // find_replace_in_file originally used NAME/FIND/REPLACE.
  [BLOCK_TYPES.FIND_REPLACE_IN_FILE]: [
    ['NAME', 'FILENAME'],
    ['FIND', 'KEY'],
    ['REPLACE', 'VALUE'],
  ],
};

function migrateBlock(block: BlockState): void {
  const renames = typeof block.type === 'string' ? INPUT_RENAMES[block.type] : undefined;
  if (renames && block.inputs && typeof block.inputs === 'object') {
    for (const [from, to] of renames) {
      const value = block.inputs[from];
      if (value === undefined) continue;
      if (block.inputs[to] === undefined) {
        block.inputs[to] = value;
      }
      delete block.inputs[from];
    }
  }
  // Recurse through nested children (real blocks and shadows alike).
  for (const input of Object.values(block.inputs ?? {})) {
    if (input?.shadow) migrateBlock(input.shadow);
    if (input?.block) migrateBlock(input.block);
  }
  if (block.next?.shadow) migrateBlock(block.next.shadow);
  if (block.next?.block) migrateBlock(block.next.block);
}

/**
 * Rewrite stale serialized workspace state so the current block catalog can
 * load it. Never mutates the input; returns the original object when no
 * workspace blocks are present.
 */
export function migrateBlocklyState(state: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray((state as WorkspaceState)?.blocks?.blocks)) return state;
  const migrated = structuredClone(state) as WorkspaceState;
  for (const block of migrated.blocks?.blocks ?? []) {
    migrateBlock(block);
  }
  return migrated as Record<string, unknown>;
}
