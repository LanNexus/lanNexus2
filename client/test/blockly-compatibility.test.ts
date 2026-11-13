import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import * as Blockly from 'blockly';
import { registerBlocks, registerGenerators, setServerConfigs } from '../src/blocky/blocks';
import { generateCode, loadFromJSON } from '../src/blocky/workspace';

registerBlocks(Blockly);
registerGenerators(Blockly);

let workspace: Blockly.Workspace;

beforeEach(() => {
  Blockly.Events.disable();
  workspace = new Blockly.Workspace();
});

afterEach(() => {
  workspace.dispose();
  Blockly.Events.enable();
});

function text(value: string) {
  return { block: { type: 'text_literal', fields: { VALUE: value } } };
}

test('old JSON retains file input names, Windows paths, text mutation, and generated script', () => {
  const state = {
    blocks: {
      languageVersion: 0,
      blocks: [{
        type: 'start_block',
        next: { block: {
          type: 'find_replace_in_file',
          inputs: {
            PATH: text('C:\\Games\\{{name}}'),
            NAME: text('server.cfg'),
            FIND: text('old'),
            REPLACE: {
              block: {
                type: 'text_compose',
                extraState: { itemCount: 2 },
                inputs: { VALUE_INPUT: text('port='), VALUE_INPUT_1: { block: { type: 'port_variable' } } },
              },
            },
          },
          next: { block: { type: 'run_block' } },
        } },
      }],
    },
  };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const expected = 'await findReplaceInFile(`C:\\\\Games\\\\${name}`, `server.cfg`, `old`, `port=${port}`);\n'
    + 'await run(executable, {});\n';
  expect(generateCode(workspace)).toBe(expected);

  const saved = Blockly.serialization.workspaces.save(workspace);
  expect(loadFromJSON(workspace, JSON.stringify(saved))).toBe(true);
  expect(generateCode(workspace)).toBe(expected);
  expect(workspace.getBlocksByType('find_replace_in_file', false)).toHaveLength(1);
});

test('old named variable selections and mixed launch arguments survive loading', () => {
  const state = {
    blocks: {
      languageVersion: 0,
      blocks: [{
        type: 'start_block',
        next: { block: {
          type: 'set_variable',
          fields: { VAR_NAME: 'SERVER_NAME' },
          inputs: { VALUE: text('LAN Server') },
          next: { block: {
            type: 'run_block',
            inputs: {
              launchParams: { block: {
                type: 'key_value_pair',
                fields: { KEY: '-name' },
                inputs: {
                  VALUE_INPUT: {
                    block: { type: 'get_variable', extraState: { varName: 'SERVER_NAME' }, fields: { VAR_NAME: 'SERVER_NAME' } },
                  },
                },
                next: { block: {
                  type: 'key_equals_value_pair',
                  fields: { KEY: 'port' },
                  inputs: { VALUE_INPUT: { block: { type: 'port_variable' } } },
                } },
              } },
            },
          } },
        } },
      }],
    },
  };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  expect(generateCode(workspace)).toBe(
    'let SERVER_NAME = `LAN Server`;\nawait run(executable, `-name ${SERVER_NAME} port=${port}`);\n',
  );
  expect(workspace.getBlocksByType('get_variable', false)[0]?.getFieldValue('VAR_NAME')).toBe('SERVER_NAME');
});

test('server config URLs are retained and disconnected commands are excluded', () => {
  setServerConfigs([{ name: 'server.cfg', url: '/uploads/servers/configs/server.cfg' }]);
  expect(loadFromJSON(workspace, JSON.stringify({
    blocks: {
      languageVersion: 0,
      blocks: [
        {
          type: 'start_block',
          next: { block: {
            type: 'download_server_config',
            fields: { CONFIG_NAME: 'server.cfg' },
            inputs: { DEST_PATH: text('C:\\Server') },
          } },
        },
        { type: 'remove_folder', inputs: { PATH: text('C:\\Server'), NAME: text('unused') } },
      ],
    },
  }))).toBe(true);
  expect(generateCode(workspace)).toBe(
    'await downloadServerConfig("server.cfg", `C:\\\\Server`, "server.cfg", "/uploads/servers/configs/server.cfg");\n',
  );
  expect(workspace.getBlocksByType('remove_folder', false)[0]?.isEnabled()).toBe(false);
});

test('a failed load reports the error and removes partial blocks', () => {
  const errorLog = spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(loadFromJSON(workspace, JSON.stringify({
      blocks: {
        languageVersion: 0,
        blocks: [
          { type: 'start_block', next: { block: { type: 'create_folder' } } },
          { type: 'unknown_legacy_block' },
        ],
      },
    }))).toBe(false);
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(workspace.getAllBlocks(false).map((block) => block.type)).toEqual(['start_block']);
    expect(generateCode(workspace)).toBe('');
  } finally {
    errorLog.mockRestore();
  }
});
