import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import * as Blockly from 'blockly';
import { registerBlocks, registerGenerators, setServerConfigs } from '../src/blocky/blocks';
import { generateCode, loadFromJSON } from '../src/blocky/workspace';
import { setWorkspaceServerContext } from '../src/blocky/server-context';
import { createToolboxConfig } from '../src/blocky/toolboxes';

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

test('runtime configuration getter belongs to Configs only in server-capable toolboxes', () => {
  for (const editorType of ['server', 'both'] as const) {
    const toolbox = createToolboxConfig({ editorType }) as Blockly.utils.toolbox.CategoryToolbox;
    expect(toolbox.contents).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Configs', contents: expect.arrayContaining([
        { kind: 'block', type: 'download_server_config' },
        { kind: 'block', type: 'get_config_value' },
      ]) }),
      expect.objectContaining({ name: 'Vars', contents: expect.not.arrayContaining([
        expect.objectContaining({ type: 'get_config_value' }),
      ]) }),
    ]));
  }
  const game = createToolboxConfig({ editorType: 'game' }) as Blockly.utils.toolbox.CategoryToolbox;
  expect(game.contents).not.toEqual(expect.arrayContaining([
    expect.objectContaining({ contents: expect.arrayContaining([
      expect.objectContaining({ type: 'get_config_value' }),
    ]) }),
  ]));
});

test('runtime configuration getter uses the same orange as Download Config', () => {
  const getter = workspace.newBlock('get_config_value');
  const download = workspace.newBlock('download_server_config');
  expect(getter.getColour()).toBe('#e8913a');
  expect(getter.getColour()).toBe(download.getColour());
});

test('runtime configuration getter escapes exact keys and roundtrips alongside script-local variables', () => {
  const key = 'port"); throw new Error("injected"); //\\\n${secret}`';
  setWorkspaceServerContext(workspace, { serverConfigFields: [{ key }] });
  const state = { blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: {
      type: 'set_variable', fields: { VAR_NAME: 'LOCAL_PORT' },
      inputs: { VALUE: { block: { type: 'get_config_value', fields: { CONFIG_KEY: key } } } },
      next: { block: { type: 'run_block', inputs: { launchParams: { block: {
        type: 'key_value_pair', fields: { KEY: '-port' }, inputs: { VALUE_INPUT: { block: {
          type: 'get_variable', extraState: { varName: 'LOCAL_PORT' }, fields: { VAR_NAME: 'LOCAL_PORT' },
        } } },
      } } } } },
    } },
  }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const expected = `let LOCAL_PORT = (getConfigValue(${JSON.stringify(key)}));\nawait run(executable, {"-port": LOCAL_PORT});\n`;
  expect(generateCode(workspace)).toBe(expected);
  const saved = Blockly.serialization.workspaces.save(workspace);
  expect(loadFromJSON(workspace, JSON.stringify(saved))).toBe(true);
  const actual = generateCode(workspace);
  expect(actual).toBe(expected);
  // Execute with an inert run helper to prove the key stays data, never source.
  const seen: string[] = [];
  const launches: unknown[] = [];
  const execute = new Function('getConfigValue', 'run', 'executable', `return (async () => { ${actual} })();`);
  return execute((requested: string) => { seen.push(requested); return 1234; }, async (...args: unknown[]) => { launches.push(args); }, 'server')
    .then(() => {
      expect(seen).toEqual([key]);
      expect(launches).toEqual([['server', { '-port': 1234 }]]);
    });
});

test('legacy Download Config uses only its own workspace URL when another editor has the same filename', () => {
  setServerConfigs([{ name: 'server.cfg', url: '/wrong-global' }]);
  setWorkspaceServerContext(workspace, { serverConfigs: [{ name: 'server.cfg', url: '/own-url' }] });
  expect(loadFromJSON(workspace, JSON.stringify({ blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: {
      type: 'download_server_config', fields: { CONFIG_NAME: 'server.cfg' }, inputs: { DEST_PATH: text('/server') },
    } },
  }] } }))).toBe(true);
  expect(generateCode(workspace)).toBe('await downloadServerConfig("server.cfg", `/server`, "server.cfg", "/own-url");\n');
});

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
