/**
 * Workspace rules: single Start enforcement, disconnected-block hatching, and
 * input validation.
 */
import * as Blockly from 'blockly';
import { BLOCK_TYPES, cleanupAutoChildren } from './blocks';
import type { BlockValidationIssue } from './types';

export const DISCONNECTED_REASON = 'disconnected';

/** Re-entrancy guard so rule application never recurses into itself. */
let applyingRules = false;

/** Start block that currently carries the "extra Start removed" warning. */
let warnedStart: Blockly.Block | null = null;

/** Blocks that are never hatched for being disconnected from Start. */
export function isExemptFromDisconnection(block: Blockly.Block): boolean {
  return block.type === BLOCK_TYPES.CUSTOM_VAR_FRAME;
}

/** Collect every block reachable from root through inputs and next links. */
function collectReachable(root: Blockly.Block): Set<Blockly.Block> {
  const seen = new Set<Blockly.Block>();
  const stack: Blockly.Block[] = [root];
  while (stack.length > 0) {
    const block = stack.pop();
    if (!block || seen.has(block)) continue;
    seen.add(block);
    for (const input of block.inputList) {
      const target = input.connection?.targetBlock();
      if (target) stack.push(target);
    }
    const next = block.getNextBlock();
    if (next) stack.push(next);
  }
  return seen;
}

function clearTransientWarning(): void {
  if (warnedStart && !warnedStart.isDisposed()) {
    warnedStart.setWarningText(null);
  }
  warnedStart = null;
}

/**
 * Enforce the Blocky workspace rules:
 * - exactly one Start block (auto-created when missing)
 * - blocks unreachable from Start are hatched
 * - auto-created default children displaced by a load are removed
 *
 * Events are suppressed while the rules run so the mutations do not trigger
 * recursive rule application.
 */
export function enforceWorkspaceRules(workspace: Blockly.WorkspaceSvg): void {
  if (applyingRules) return;
  applyingRules = true;
  try {
    Blockly.Events.disable();
    clearTransientWarning();
    cleanupAutoChildren(workspace);

    const starts = workspace
      .getBlocksByType(BLOCK_TYPES.START, false)
      .filter((block) => !block.isShadow());

    if (starts.length > 1) {
      const [first, ...extras] = starts;
      for (const extra of extras) {
        extra.dispose();
      }
      first.setWarningText('Only one Start block is allowed. Extra Start blocks were removed.');
      warnedStart = first;
      const target = first;
      setTimeout(() => {
        Blockly.Events.disable();
        try {
          if (warnedStart === target && !target.isDisposed()) {
            target.setWarningText(null);
          }
        } finally {
          Blockly.Events.enable();
        }
        if (warnedStart === target) warnedStart = null;
      }, 5000);
    } else if (starts.length === 0) {
      const start = workspace.newBlock(BLOCK_TYPES.START) as Blockly.BlockSvg;
      if (typeof start.initSvg === 'function') {
        start.initSvg();
      }
      start.moveBy(40, 40);
    }

    const effectiveStart = workspace
      .getBlocksByType(BLOCK_TYPES.START, false)
      .find((block) => !block.isShadow());

    if (!effectiveStart) return;

    const reachable = collectReachable(effectiveStart);

    // The custom variable frame is a declaration container, not part of the
    // Start chain. Exempt it and everything nested inside it.
    const exempt = new Set<Blockly.Block>();
    for (const block of workspace.getAllBlocks(false)) {
      if (isExemptFromDisconnection(block)) {
        collectReachable(block).forEach((nested) => exempt.add(nested));
      }
    }

    for (const block of workspace.getAllBlocks(false)) {
      if (block.isShadow()) continue;
      if (exempt.has(block)) {
        block.setDisabledReason(false, DISCONNECTED_REASON);
        continue;
      }
      block.setDisabledReason(!reachable.has(block), DISCONNECTED_REASON);
    }
  } finally {
    Blockly.Events.enable();
    applyingRules = false;
  }
}

/**
 * Report value inputs with no connected block. This is exposed for future
 * validation UI; it is deliberately not wired into the change listener.
 */
export function validateBlocks(workspace: Blockly.WorkspaceSvg): BlockValidationIssue[] {
  const issues: BlockValidationIssue[] = [];
  for (const block of workspace.getAllBlocks(false)) {
    if (block.isShadow()) continue;
    for (const input of block.inputList) {
      if (input.connection?.type !== Blockly.ConnectionType.INPUT_VALUE) continue;
      if (input.connection.targetBlock()) continue;
      issues.push({
        blockId: block.id,
        blockType: block.type,
        inputName: input.name,
        message: `Input "${input.name}" on ${block.type} is not connected.`,
      });
    }
  }
  return issues;
}
