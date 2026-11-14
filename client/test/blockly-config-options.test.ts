import { afterEach, expect, spyOn, test } from 'bun:test';
import * as Blockly from 'blockly';
import { javascriptGenerator } from 'blockly/javascript';
import { registerBlocks, registerGenerators } from '../src/blocky/blocks';
import { getWorkspaceServerContext, setWorkspaceServerContext } from '../src/blocky/server-context';

registerBlocks(Blockly);
registerGenerators(Blockly);
const workspaces: Blockly.Workspace[] = [];
function workspace() {
  const result = new Blockly.Workspace();
  workspaces.push(result);
  return result;
}
afterEach(() => workspaces.splice(0).forEach((item) => item.dispose()));
function options(block: Blockly.Block, field: string) {
  return (block.getField(field) as Blockly.FieldDropdown).getOptions(false);
}

test('flyout previews resolve their target editor context even when getRootWorkspace returns null', () => {
  const first = workspace();
  const second = workspace();
  // A rendered Blockly flyout owns a separate workspace with targetWorkspace
  // pointing to the editor; it is not a child in the root-workspace hierarchy.
  // Use real headless blocks and fields with that same ownership relationship.
  const firstFlyout = Object.assign(workspace(), { targetWorkspace: first });
  const secondFlyout = Object.assign(workspace(), { targetWorkspace: second });
  expect(firstFlyout.getRootWorkspace()).toBeNull();
  expect(secondFlyout.getRootWorkspace()).toBeNull();
  setWorkspaceServerContext(first, {
    serverConfigs: [{ name: 'first.cfg', url: '/first' }], serverConfigFields: [{ key: 'firstKey' }],
  });
  setWorkspaceServerContext(second, {
    serverConfigs: [{ name: 'second.cfg', url: '/second' }], serverConfigFields: [{ key: 'secondKey' }],
  });
  const firstKey = firstFlyout.newBlock('get_config_value');
  const firstFile = firstFlyout.newBlock('download_server_config');
  const secondKey = secondFlyout.newBlock('get_config_value');
  const secondFile = secondFlyout.newBlock('download_server_config');
  expect(getWorkspaceServerContext(firstFlyout)).toEqual(getWorkspaceServerContext(first));
  expect(options(firstKey, 'CONFIG_KEY')).toEqual([['firstKey', 'firstKey']]);
  expect(options(firstFile, 'CONFIG_NAME')).toEqual([['first.cfg', 'first.cfg']]);
  expect(options(secondKey, 'CONFIG_KEY')).toEqual([['secondKey', 'secondKey']]);
  expect(options(secondFile, 'CONFIG_NAME')).toEqual([['second.cfg', 'second.cfg']]);

  setWorkspaceServerContext(first, {
    serverConfigs: [{ name: 'added.cfg', url: '/added' }], serverConfigFields: [{ key: 'addedKey' }],
  });
  expect(options(firstKey, 'CONFIG_KEY')).toEqual([
    ['addedKey', 'addedKey'], ['firstKey (unavailable)', 'firstKey'],
  ]);
  expect(options(firstFile, 'CONFIG_NAME')).toEqual([
    ['added.cfg', 'added.cfg'], ['first.cfg (unavailable)', 'first.cfg'],
  ]);
  expect(options(firstFlyout.newBlock('get_config_value'), 'CONFIG_KEY')).toEqual([['addedKey', 'addedKey']]);
  expect(options(firstFlyout.newBlock('download_server_config'), 'CONFIG_NAME')).toEqual([['added.cfg', 'added.cfg']]);
  expect(options(secondKey, 'CONFIG_KEY')).toEqual([['secondKey', 'secondKey']]);
  expect(options(secondFile, 'CONFIG_NAME')).toEqual([['second.cfg', 'second.cfg']]);
  expect(getWorkspaceServerContext(secondFlyout)).toEqual(getWorkspaceServerContext(second));
});

test('file and field options are workspace scoped and live for existing and newly created blocks', () => {
  const first = workspace();
  const second = workspace();
  setWorkspaceServerContext(first, { serverConfigs: [{ name: 'first.cfg', url: '/first' }], serverConfigFields: [{ key: 'port' }] });
  setWorkspaceServerContext(second, { serverConfigs: [{ name: 'second.cfg', url: '/second' }], serverConfigFields: [{ key: 'password' }] });
  const file = first.newBlock('download_server_config');
  const key = first.newBlock('get_config_value');
  const otherFile = second.newBlock('download_server_config');
  const otherKey = second.newBlock('get_config_value');
  expect(options(file, 'CONFIG_NAME')).toEqual([['first.cfg', 'first.cfg']]);
  expect(options(key, 'CONFIG_KEY')).toEqual([['port', 'port']]);
  setWorkspaceServerContext(first, { serverConfigs: [{ name: 'new.cfg', url: '/new' }], serverConfigFields: [{ key: 'newKey' }] });
  expect(file.getFieldValue('CONFIG_NAME')).toBe('first.cfg');
  expect(key.getFieldValue('CONFIG_KEY')).toBe('port');
  expect(options(file, 'CONFIG_NAME')).toContainEqual(['first.cfg (unavailable)', 'first.cfg']);
  expect(options(key, 'CONFIG_KEY')).toContainEqual(['port (unavailable)', 'port']);
  expect(options(first.newBlock('get_config_value'), 'CONFIG_KEY')).toEqual([['newKey', 'newKey']]);
  expect(options(first.newBlock('download_server_config'), 'CONFIG_NAME')).toEqual([['new.cfg', 'new.cfg']]);
  expect(options(otherFile, 'CONFIG_NAME')).toEqual([['second.cfg', 'second.cfg']]);
  expect(options(otherKey, 'CONFIG_KEY')).toEqual([['password', 'password']]);
});

test('context refresh does not change serialized blocks, emit changes, generate code or add undo entries', async () => {
  const target = workspace();
  setWorkspaceServerContext(target, { serverConfigFields: [{ key: 'port' }] });
  target.newBlock('get_config_value');
  target.newBlock('download_server_config');
  await new Promise((resolve) => setTimeout(resolve, 30));
  target.clearUndo();
  const saved = Blockly.serialization.workspaces.save(target);
  const events: Blockly.Events.Abstract[] = [];
  target.addChangeListener((event) => events.push(event));
  const generator = spyOn(javascriptGenerator, 'workspaceToCode');
  try {
    setWorkspaceServerContext(target, { serverConfigFields: [{ key: 'renamed' }], serverConfigs: [{ name: 'added.cfg', url: '/added' }] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(Blockly.serialization.workspaces.save(target)).toEqual(saved);
    expect(events).toEqual([]);
    expect(target.getUndoStack()).toHaveLength(0);
    expect(generator).not.toHaveBeenCalled();
  } finally {
    generator.mockRestore();
  }
});

test('saved missing keys and files survive roundtrip without selecting a replacement', () => {
  const target = workspace();
  setWorkspaceServerContext(target, { serverConfigs: [{ name: 'available.cfg', url: '/available' }], serverConfigFields: [{ key: 'available' }] });
  Blockly.serialization.workspaces.load({ blocks: { languageVersion: 0, blocks: [
    { type: 'get_config_value', fields: { CONFIG_KEY: 'removed' } },
    { type: 'download_server_config', fields: { CONFIG_NAME: 'removed.cfg' } },
  ] } }, target);
  const saved = Blockly.serialization.workspaces.save(target);
  Blockly.serialization.workspaces.load(saved, target);
  const key = target.getBlocksByType('get_config_value', false)[0]!;
  const file = target.getBlocksByType('download_server_config', false)[0]!;
  expect(key.getFieldValue('CONFIG_KEY')).toBe('removed');
  expect(file.getFieldValue('CONFIG_NAME')).toBe('removed.cfg');
  expect(options(key, 'CONFIG_KEY')).toContainEqual(['removed (unavailable)', 'removed']);
  expect(options(file, 'CONFIG_NAME')).toContainEqual(['removed.cfg (unavailable)', 'removed.cfg']);
  setWorkspaceServerContext(target, { serverConfigFields: [{ key: 'removed' }], serverConfigs: [{ name: 'removed.cfg', url: '/restored' }] });
  expect(options(key, 'CONFIG_KEY')).toEqual([['removed', 'removed']]);
  expect(options(file, 'CONFIG_NAME')).toEqual([['removed.cfg', 'removed.cfg']]);
});
