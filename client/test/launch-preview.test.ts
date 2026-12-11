import { expect, test } from 'bun:test';
import { combinedLaunchWorkspace } from '../src/utils/launch-preview';
import { generateHeadlessCode } from '../src/blocky/workspace';

const workspace = (name: string) => ({ blocks: { languageVersion: 0, blocks: [{
  type: 'start_block', id: 'same-start', next: { block: {
    type: 'set_variable', id: 'same-command', fields: { VAR_NAME: name },
    inputs: { VALUE: { block: { type: 'text_literal', id: 'same-value', fields: { VALUE: name } } } },
  } },
}] } });

test('combined preview shows preparation before launch without changing saved workspaces', () => {
  const hook = workspace('PREPARATION');
  const launch = workspace('LAUNCH');
  const originals = structuredClone({ hook, launch });
  const combined = combinedLaunchWorkspace(hook, launch)!;
  const code = generateHeadlessCode(combined);
  expect(code.indexOf('let PREPARATION')).toBeLessThan(code.indexOf('let LAUNCH'));
  expect(code).toContain('let LAUNCH');
  expect({ hook, launch }).toEqual(originals);
  expect(JSON.stringify(combined)).not.toContain('same-command');
});

test('a combined preview never represents a missing or code-only segment as Blockly', () => {
  for (const missing of [null, undefined, {}, { blocks: { blocks: [{ type: 'start_block' }] } }]) {
    expect(combinedLaunchWorkspace(missing, workspace('LAUNCH'))).toBeNull();
    expect(combinedLaunchWorkspace(workspace('PREPARATION'), missing)).toBeNull();
  }
});