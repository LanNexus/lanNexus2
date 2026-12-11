import { expect, test } from 'bun:test';
import * as Blockly from 'blockly';
import { getLaunchVariables, validateWorkspaceOperation } from '../src/blocky/operation-context';
import { createToolboxConfig } from '../src/blocky/toolboxes';
import { generateHeadlessCode, getHeadlessBlockCatalog, loadFromJSON } from '../src/blocky/workspace';
import { setWorkspaceServerContext } from '../src/blocky/server-context';

test('Before Launch rejects nested, shadow and disabled acquisition blocks without restricting Play', () => {
  for (const block of [
    { inputs: { VALUE: { shadow: { type: 'get_or_start_server' } } } },
    { next: { block: { type: 'get_or_start_server', enabled: false } } },
  ]) {
    const state = { blocks: { blocks: [block] } };
    expect(() => validateWorkspaceOperation(state, 'prePlay')).toThrow('Before Launch');
    expect(() => validateWorkspaceOperation(state, 'play')).not.toThrow();
  }
});

const chain = (block: object) => ({ blocks: { languageVersion: 0, blocks: [{ type: 'start_block', next: { block } }] } });

test('only outer enabled Set Variable declarations are exported from the Start chain', () => {
  const state = chain({ type: 'set_variable', fields: { VAR_NAME: 'PROFILE' }, next: { block: {
    type: 'for_index', fields: { VAR_NAME: 'INDEX' }, inputs: { DO: { block: {
      type: 'set_variable', fields: { VAR_NAME: 'INNER' },
    } } }, next: { block: {
      type: 'set_variable', fields: { VAR_NAME: 'DISABLED' }, disabledReasons: ['MANUALLY_DISABLED'], next: { block: {
        type: 'set_variable', fields: { VAR_NAME: 'AFTER' },
      } },
    } },
  } } });
  state.blocks.blocks.push({ type: 'set_variable', fields: { VAR_NAME: 'DISCONNECTED' } } as any);
  expect(getLaunchVariables(state)).toEqual(['PROFILE', 'AFTER']);
  expect(getLaunchVariables(null)).toEqual([]);
});

test('game launch toolboxes are reduced and preparation has no launch tools', () => {
  for (const operation of ['play', 'join'] as const) {
    const config = createToolboxConfig({ editorType: 'game', operation }) as Blockly.utils.toolbox.CategoryToolbox;
    expect(config.contents.map(category => 'name' in category ? category.name : null)).toEqual(['Run', 'Agent', 'Variables']);
    const serialized = JSON.stringify(config);
    for (const type of ['get_variable', 'assign_variable', 'game_server_ip', 'game_server_port']) expect(serialized).toContain(type);
    for (const type of ['set_variable', 'create_file', 'run_command']) expect(serialized).not.toContain(type);
  }
  const preparation = createToolboxConfig({ editorType: 'game', operation: 'prePlay' }) as Blockly.utils.toolbox.CategoryToolbox;
  const names = preparation.contents.map(category => 'name' in category ? category.name : null);
  for (const name of ['File', 'Folder', 'Hex File', 'Signing', 'Registry', 'Text', 'Math', 'Control', 'Custom Vars', 'Variables']) expect(names).toContain(name);
  expect(names).not.toContain('Run');
  expect(names).not.toContain('Agent');
  expect(JSON.stringify(preparation)).not.toContain('get_or_start_server');
  expect(JSON.stringify(getHeadlessBlockCatalog('game', 'prePlay'))).not.toContain('run_block');
  for (const operation of ['install', 'uninstall', 'play', 'stop', 'query'] as const) {
    const server = JSON.stringify(createToolboxConfig({ editorType: 'server', operation }));
    for (const name of ['Run', 'File', 'Configs', 'Custom Vars']) expect(server).toContain(`"name":"${name}"`);
    expect(server).toContain('run_command');
  }
});

test('headless hook compilation rejects acquisition and keeps legacy Play preparation blocks loadable', () => {
  expect(() => generateHeadlessCode(chain({ type: 'get_or_start_server', enabled: false }), {}, 'prePlay')).toThrow('Before Launch');
  const state = chain({ type: 'set_variable', fields: { VAR_NAME: 'LEGACY' }, inputs: { VALUE: { block: { type: 'text_literal', fields: { VALUE: 'saved' } } } } });
  expect(generateHeadlessCode(state, {}, 'play')).toContain('let LEGACY');
  expect(generateHeadlessCode(state, {}, 'prePlay')).toContain('let LEGACY');
});

test('headless launch context supports shared variable reads and assignment without declarations', () => {
  const state = chain({ type: 'assign_variable', fields: { VAR_NAME: 'PROFILE' }, inputs: { VALUE: { block: {
    type: 'get_variable', fields: { VAR_NAME: 'PROFILE' },
  } } } });
  for (const operation of ['play', 'join'] as const) {
    const code = generateHeadlessCode(state, { launchVariables: ['PROFILE'] }, operation);
    expect(code).toContain('PROFILE = PROFILE;');
    expect(code).not.toContain('let PROFILE');
  }
  const catalog = getHeadlessBlockCatalog('game', 'join', { launchVariables: ['PROFILE'] });
  const assign = catalog.find(block => block.type === 'assign_variable')!;
  expect(assign.inputs.flatMap(input => input.fields).find(field => field.name === 'VAR_NAME')!.options).toContainEqual(['PROFILE', 'PROFILE']);
});

test('variable contexts are workspace-scoped and missing references retain their saved selection', () => {
  generateHeadlessCode({});
  const first = new Blockly.Workspace();
  const second = new Blockly.Workspace();
  Blockly.Events.disable();
  try {
    setWorkspaceServerContext(first, { launchVariables: ['FIRST'] });
    setWorkspaceServerContext(second, { launchVariables: ['SECOND'] });
    for (const type of ['get_variable', 'assign_variable']) {
      const block = first.newBlock(type);
      block.setFieldValue('FIRST', 'VAR_NAME');
      const field = block.getField('VAR_NAME') as Blockly.FieldDropdown;
      expect(field.getOptions(false)).toContainEqual(['FIRST', 'FIRST']);
      const other = second.newBlock(type).getField('VAR_NAME') as Blockly.FieldDropdown;
      expect(other.getOptions(false)).not.toContainEqual(['FIRST', 'FIRST']);
      expect(other.getOptions(false)).toContainEqual(['SECOND', 'SECOND']);
    }
    const saved = Blockly.serialization.workspaces.save(first);
    setWorkspaceServerContext(first, { launchVariables: [] });
    expect(Blockly.serialization.workspaces.save(first)).toEqual(saved);
    for (const block of first.getAllBlocks(false)) {
      expect(block.getFieldValue('VAR_NAME')).toBe('FIRST');
      expect((block.getField('VAR_NAME') as Blockly.FieldDropdown).getOptions(false)).toContainEqual(['FIRST (unavailable)', 'FIRST']);
    }
    expect(loadFromJSON(second, JSON.stringify(saved), true)).toBe(true);
    for (const block of second.getAllBlocks(false)) expect(block.getFieldValue('VAR_NAME')).toBe('FIRST');
  } finally {
    first.dispose();
    second.dispose();
    Blockly.Events.enable();
  }
});