import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import * as Blockly from 'blockly';
import { registerBlocks, registerGenerators, setServerConfigs } from '../src/blocky/blocks';
import { centerWorkspace, generateCode, generateHeadlessCode, loadFromJSON } from '../src/blocky/workspace';
import { setWorkspaceServerContext } from '../src/blocky/server-context';
import { createToolboxConfig, toolboxConfig } from '../src/blocky/toolboxes';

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

test('workspace centers block bounds horizontally and aligns the top at different zoom levels', () => {
  const offsets: number[][] = [];
  const preview = {
    getMetrics: () => ({ viewWidth: 800 }),
    getTopBlocks: () => [{}],
    getBlocksBoundingBox: () => ({ left: -100, right: 300, top: 50 }),
    getScale: () => 1.5,
    scroll: (x: number, y: number) => offsets.push([x, y]),
  } as unknown as Blockly.WorkspaceSvg;
  centerWorkspace(preview);
  expect(offsets).toEqual([[250, -51]]);
});

test('dynamic hex file passes the computed byte count and data to the runtime', async () => {
  const state = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', next: { block: {
    type: 'create_hex_file_dynamic', inputs: {
      PATH: text('/save'), NAME: text('metadata'),
      SIZE: { block: { type: 'hex_byte_length', inputs: { HEX: text('41004200') } } },
      SECTIONS: { block: { type: 'hex_section', inputs: { ADDRESS: text('0'), DATA: text('41004200') } } },
    },
  } } }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const calls: unknown[] = [];
  const execute = new Function('createHexFile', `return (async () => { ${generateCode(workspace)} })();`);
  await execute(async (...args: unknown[]) => calls.push(args));
  expect(calls).toEqual([['/save', 'metadata', 4, [{ address: '0', data: '41004200' }]]]);
});

test('text length assertion rejects invalid UTF-16 lengths before subsequent commands', async () => {
  const state = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', next: { block: {
    type: 'assert_text_length', fields: { MIN: 1, MAX: 11 }, inputs: { TEXT: { block: { type: 'username_variable' } } },
    next: { block: { type: 'run_block' } },
  } } }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const calls: string[] = [];
  const execute = new Function('username', 'run', 'executable', `return (async () => { ${generateCode(workspace)} })();`);
  await execute('Alice', async () => calls.push('run'), 'game');
  await expect(execute('', async () => calls.push('run'), 'game')).rejects.toThrow('Text length');
  await expect(execute('0123456789ab', async () => calls.push('run'), 'game')).rejects.toThrow('Text length');
  expect(calls).toEqual(['run']);
});

test('headless compilation uses the editor generator and server config context', () => {
  const state = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', next: { block: {
    type: 'download_server_config', fields: { CONFIG_NAME: 'server.cfg' }, inputs: { DEST_PATH: text('/server') },
  } } }] } };
  expect(generateHeadlessCode(state, { serverConfigs: [{ name: 'server.cfg', url: '/own-url' }] }))
    .toBe('await downloadServerConfig("server.cfg", `/server`, "server.cfg", "/own-url");\n');
});

test('BigInt literals preserve exact large integer values and reject invalid input', async () => {
  for (const toolbox of [toolboxConfig, ...(['game', 'server', 'both'] as const).map(editorType => createToolboxConfig({ editorType }))]) {
    expect((toolbox as Blockly.utils.toolbox.CategoryToolbox).contents).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Math', contents: expect.arrayContaining([{ kind: 'block', type: 'bigint_value' }]) }),
    ]));
  }
  const state = { blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: { type: 'create_folder', inputs: {
      PATH: text('/save'), NAME: { block: { type: 'number_to_string', inputs: {
        VALUE: { block: { type: 'bigint_value', fields: { VALUE: '1469598103934665603n' } } },
        RADIX: { block: { type: 'number_value', fields: { VALUE: 10 } } },
      } } },
    } } },
  }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const code = generateCode(workspace);
  expect(code).toContain('BigInt("1469598103934665603")');
  expect(loadFromJSON(workspace, JSON.stringify(Blockly.serialization.workspaces.save(workspace)))).toBe(true);
  expect(generateCode(workspace)).toBe(code);
  const literal = workspace.getBlocksByType('bigint_value', false)[0]!;
  const calls: string[] = [];
  const execute = async () => new Function('createFolder', `return (async () => { ${generateCode(workspace)} })();`)(
    async (_path: string, value: string) => calls.push(value));
  await execute();
  expect(calls.at(-1)).toBe('1469598103934665603');
  for (const input of ['0xffffffffffffn', '0b1010', '0o17n', '-123n', '000123']) {
    literal.setFieldValue(input, 'VALUE');
    await execute();
    expect(calls.at(-1)).toBe(BigInt(input.replace(/n$/, '')).toString());
  }
  literal.setFieldValue('1); throw new Error("bad")', 'VALUE');
  expect(literal.getFieldValue('VALUE')).toBe('000123');
});

test('lowercase and padEnd blocks compose, roundtrip, and appear in text toolboxes', async () => {
  for (const toolbox of [toolboxConfig, ...(['game', 'server', 'both'] as const).map(editorType => createToolboxConfig({ editorType }))]) {
    expect((toolbox as Blockly.utils.toolbox.CategoryToolbox).contents).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Text', contents: expect.arrayContaining([
        { kind: 'block', type: 'text_lowercase' }, { kind: 'block', type: 'text_pad_end' },
      ]) }),
    ]));
  }
  const state = { blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: { type: 'create_folder', inputs: {
      PATH: text('/save'), NAME: { block: { type: 'text_pad_end', inputs: {
        TEXT: { block: { type: 'text_lowercase', inputs: { TEXT: { block: { type: 'username_variable' } } } } },
        LENGTH: { block: { type: 'number_value', fields: { VALUE: 6 } } }, PAD: text('ab'),
      } } },
    } } },
  }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const code = generateCode(workspace);
  expect(code).toContain('.toLowerCase()');
  expect(code).toContain('.padEnd(6, `ab`)');
  expect(loadFromJSON(workspace, JSON.stringify(Blockly.serialization.workspaces.save(workspace)))).toBe(true);
  expect(generateCode(workspace)).toBe(code);
  const calls: string[] = [];
  const execute = new Function('createFolder', 'username', `return (async () => { ${code} })();`);
  for (const value of ['ABC', 'LONGNAME', '']) {
    await execute(async (_path: string, folder: string) => calls.push(folder), value);
    expect(calls.at(-1)).toBe(value.toLowerCase().padEnd(6, 'ab'));
  }
});

test('48-bit text hash generates folder names and roundtrips', async () => {
  for (const editorType of ['game', 'server', 'both'] as const) {
    const toolbox = createToolboxConfig({ editorType }) as Blockly.utils.toolbox.CategoryToolbox;
    expect(toolbox.contents).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Math', contents: expect.arrayContaining([{ kind: 'block', type: 'bigint_as_uint_n' }]) }),
      expect.objectContaining({ name: 'Control', contents: expect.arrayContaining([{ kind: 'block', type: 'for_index' }]) }),
    ]));
  }
  const state = { blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: {
      type: 'create_folder', inputs: {
        PATH: text('/save/u/UDATA'),
        NAME: { block: { type: 'text_hash_48', inputs: { TEXT: { block: { type: 'username_variable' } } } } },
      },
    } },
  }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const code = generateCode(workspace);
  const saved = Blockly.serialization.workspaces.save(workspace);
  expect(loadFromJSON(workspace, JSON.stringify(saved))).toBe(true);
  expect(generateCode(workspace)).toBe(code);
  const reference = (displayName: string) => {
    let hash = 1469598103934665603n;
    for (let index = 0; index < displayName.length; index++) {
      hash ^= BigInt(displayName.charCodeAt(index));
      hash = BigInt.asUintN(64, hash * 1099511628211n);
    }
    return (hash & 0xffffffffffffn).toString(16).toUpperCase().padStart(12, '0');
  };
  const calls: unknown[] = [];
  const execute = new Function('createFolder', 'username', `return (async () => { ${code} })();`);
  for (const name of ['', 'Test Profile', 'Alice', 'A\u00e9\ud83d\ude00']) {
    await execute(async (path: string, folder: string) => calls.push([path, folder]), name);
    expect(calls.at(-1)).toEqual(['/save/u/UDATA', reference(name)]);
    expect((calls.at(-1) as string[])[1]).toMatch(/^[0-9A-F]{12}$/);
  }
});

test('composable primitives reproduce the UTF-16 folder hash', async () => {
  const number = (value: number) => ({ block: { type: 'number_value', fields: { VALUE: value } } });
  const get = (name: string) => ({ block: { type: 'get_variable', extraState: { varName: name }, fields: { VAR_NAME: name } } });
  const bigint = (value: string) => ({ block: { type: 'to_bigint', inputs: { VALUE: text(value) } } });
  const operation = (left: object, operator: string, right: object) => ({ block: {
    type: 'bigint_operation', fields: { OP: operator }, inputs: { LEFT: left, RIGHT: right },
  } });
  const state = { blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: {
      type: 'set_variable', fields: { VAR_NAME: 'HASH' }, inputs: { VALUE: bigint('1469598103934665603') },
      next: { block: {
        type: 'for_index', fields: { VAR_NAME: 'INDEX' }, inputs: {
          END: { block: { type: 'text_length_value', inputs: { TEXT: { block: { type: 'username_variable' } } } } },
          DO: { block: {
            type: 'assign_variable', fields: { VAR_NAME: 'HASH' }, inputs: { VALUE: { block: {
              type: 'bigint_as_uint_n', inputs: { BITS: number(64), VALUE: operation(
                operation(get('HASH'), '^', { block: { type: 'to_bigint', inputs: { VALUE: { block: {
                  type: 'text_char_code', inputs: { TEXT: { block: { type: 'username_variable' } }, INDEX: get('INDEX') },
                } } } } }), '*', bigint('1099511628211')) },
            } } },
          } },
        },
        next: { block: { type: 'create_folder', inputs: {
          PATH: text('/save/u/UDATA'), NAME: { block: { type: 'text_pad_start', inputs: {
            LENGTH: number(12), PAD: text('0'), TEXT: { block: { type: 'text_uppercase', inputs: { TEXT: { block: {
              type: 'number_to_string', inputs: { RADIX: number(16), VALUE: operation(get('HASH'), '&', bigint('0xffffffffffff')) },
            } } } } },
          } } },
        } } },
      } },
    } },
  }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const code = generateCode(workspace);
  const saved = Blockly.serialization.workspaces.save(workspace);
  expect(loadFromJSON(workspace, JSON.stringify(saved))).toBe(true);
  expect(generateCode(workspace)).toBe(code);
  const reference = (value: string) => {
    let hash = 1469598103934665603n;
    for (let index = 0; index < value.length; index++) hash = BigInt.asUintN(64, (hash ^ BigInt(value.charCodeAt(index))) * 1099511628211n);
    return (hash & 0xffffffffffffn).toString(16).toUpperCase().padStart(12, '0');
  };
  const calls: unknown[] = [];
  const execute = new Function('createFolder', 'username', `return (async () => { ${code} })();`);
  for (const value of ['', 'Test Profile', 'Alice', 'A\u00e9\ud83d\ude00']) {
    await execute(async (path: string, folder: string) => calls.push([path, folder]), value);
    expect(calls.at(-1)).toEqual(['/save/u/UDATA', reference(value)]);
  }
});

test('signing block is available in its own category and passes a saved result to another block', async () => {
  for (const editorType of ['game', 'server', 'both'] as const) {
    const toolbox = createToolboxConfig({ editorType }) as Blockly.utils.toolbox.CategoryToolbox;
    expect(toolbox.contents).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Signing', colour: '#168978', contents: [{ kind: 'block', type: 'sha1_prefix' }, { kind: 'block', type: 'hex_to_bytes' }] }),
    ]));
  }
  const state = { blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: {
      type: 'set_variable', fields: { VAR_NAME: 'SIGNATURE' },
      inputs: { VALUE: { block: {
        type: 'sign_bytes', fields: { ALGORITHM: 'HMAC-SHA1' },
        inputs: { BYTES: text('4869'), KEY_HEX: text('0b0b') },
      } } },
      next: { block: { type: 'run_block', inputs: { launchParams: { block: {
        type: 'key_value_pair', fields: { KEY: '-signature' }, inputs: { VALUE_INPUT: { block: {
          type: 'get_variable', extraState: { varName: 'SIGNATURE' }, fields: { VAR_NAME: 'SIGNATURE' },
        } } },
      } } } } },
    } },
  }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const code = generateCode(workspace);
  expect(code).toContain('await signBytes(');
  expect(code).toContain('{ algorithm: "HMAC-SHA1", keyHex: `0b0b` }');
  expect(workspace.getBlocksByType('sign_bytes', false)[0]?.getColour()).toBe('#168978');
  const saved = Blockly.serialization.workspaces.save(workspace);
  expect(loadFromJSON(workspace, JSON.stringify(saved))).toBe(true);
  expect(generateCode(workspace)).toBe(code);
  const calls: unknown[] = [];
  const execute = new Function('signBytes', 'run', 'executable', `return (async () => { ${code} })();`);
  await execute(async (bytes: unknown, options: unknown) => {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('bytes must be a Uint8Array or an array of bytes');
    calls.push([Array.from(bytes), options]); return 'signature';
  },
    async (...args: unknown[]) => { calls.push(args); }, 'server');
  expect(calls).toEqual([[[72, 105], { algorithm: 'HMAC-SHA1', keyHex: '0b0b' }], ['server', { '-signature': 'signature' }]]);
});

test('SHA-1 block hashes the Halo title prefix and data, including byte-array input', async () => {
  const prefix = Buffer.from('halo-linux content signature\0', 'ascii');
  const data = Buffer.alloc(48);
  Buffer.from('Test Profile', 'utf16le').copy(data, 0, 0, 22);
  data.writeInt16LE(-1, 24);
  data[42] = 3;
  const state = { blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: {
      type: 'set_variable', fields: { VAR_NAME: 'SIGNATURE' }, inputs: { VALUE: { block: {
        type: 'sha1_prefix', inputs: {
          PREFIX: text(prefix.toString('hex')),
          BYTES: { block: { type: 'hex_to_bytes', inputs: { HEX: text(data.toString('hex')) } } },
        },
      } } },
      next: { block: { type: 'run_block', inputs: { launchParams: { block: {
        type: 'key_value_pair', fields: { KEY: '-signature' }, inputs: { VALUE_INPUT: { block: {
          type: 'get_variable', extraState: { varName: 'SIGNATURE' }, fields: { VAR_NAME: 'SIGNATURE' },
        } } },
      } } } } },
    } },
  }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const code = generateCode(workspace);
  const saved = Blockly.serialization.workspaces.save(workspace);
  expect(loadFromJSON(workspace, JSON.stringify(saved))).toBe(true);
  expect(generateCode(workspace)).toBe(code);
  let actual: unknown;
  const execute = new Function('run', 'executable', `return (async () => { ${code} })();`);
  await execute(async (_executable: unknown, params: Record<string, string>) => { actual = params['-signature']; }, 'server');
  expect(actual).toBe(createHash('sha1').update(prefix).update(data).digest('hex'));
  const variant = Buffer.alloc(104);
  Buffer.from('Test Profile', 'utf16le').copy(variant, 0, 0, 22);
  variant.writeInt32LE(2, 24);
  variant.writeUInt32LE(3, 32);
  variant.writeInt32LE(300, 52);
  variant.writeFloatLE(1, 60);
  variant.writeInt32LE(15, 64);
  variant.writeInt32LE(2, 72);
  variant.writeUInt16LE(1, 100);
  const dataBlock = workspace.getBlocksByType('text_literal', false).find(block => block.getFieldValue('VALUE') === data.toString('hex'));
  expect(dataBlock).toBeDefined();
  dataBlock!.setFieldValue(variant.toString('hex'), 'VALUE');
  const variantCode = generateCode(workspace);
  await new Function('run', 'executable', `return (async () => { ${variantCode} })();`)(
    async (_executable: unknown, params: Record<string, string>) => { actual = params['-signature']; }, 'server');
  expect(actual).toBe(createHash('sha1').update(prefix).update(variant).digest('hex'));
  dataBlock!.setFieldValue('abc', 'VALUE');
  const invalidCode = generateCode(workspace);
  await expect(new Function('run', 'executable', `return (async () => { ${invalidCode} })();`)(async () => {}, 'server'))
    .rejects.toThrow('Invalid hexadecimal data');
});

test('byte arrays can be stored, restored and passed to signing without conversion to text', async () => {
  const state = { blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: {
      type: 'set_variable', fields: { VAR_NAME: 'DATA' },
      inputs: { VALUE: { block: { type: 'hex_to_bytes', inputs: { HEX: text('4869') } } } },
      next: { block: {
        type: 'set_variable', fields: { VAR_NAME: 'SIGNATURE' },
        inputs: { VALUE: { block: { type: 'sign_bytes', inputs: {
          BYTES: { block: { type: 'get_variable', extraState: { varName: 'DATA' }, fields: { VAR_NAME: 'DATA' } } },
          KEY_HEX: text('0b0b'),
        } } } },
      } },
    } },
  }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const code = generateCode(workspace);
  expect(code).not.toContain('hexToBytes(');
  expect(code).toContain('await signBytes(');
  const saved = Blockly.serialization.workspaces.save(workspace);
  expect(loadFromJSON(workspace, JSON.stringify(saved))).toBe(true);
  expect(generateCode(workspace)).toBe(code);
  let received: unknown;
  const execute = new Function('signBytes', `return (async () => { ${code} })();`);
  await execute(async (bytes: unknown) => { received = bytes; return 'signature'; });
  expect(received).toBeInstanceOf(Uint8Array);
  expect(Array.from(received as Uint8Array)).toEqual([72, 105]);
  const hexInput = workspace.getBlocksByType('text_literal', false).find(block => block.getFieldValue('VALUE') === '4869');
  hexInput?.setFieldValue('48z', 'VALUE');
  const invalidCode = generateCode(workspace);
  const executeInvalid = new Function('signBytes', `return (async () => { ${invalidCode} })();`);
  await expect(executeInvalid(async () => 'signature')).rejects.toThrow('Invalid hexadecimal data');
});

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

test('Recon configuration variables are available only in the Server toolbox and generate runtime names', () => {
  const server = createToolboxConfig({ editorType: 'server' }) as Blockly.utils.toolbox.CategoryToolbox;
  expect(server.contents).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Vars', contents: expect.arrayContaining([
      { kind: 'block', type: 'reconport_variable' },
      { kind: 'block', type: 'reconpass_variable' },
    ]) }),
  ]));

  const game = createToolboxConfig({ editorType: 'game' }) as Blockly.utils.toolbox.CategoryToolbox;
  expect(game.contents).not.toEqual(expect.arrayContaining([
    expect.objectContaining({ contents: expect.arrayContaining([
      expect.objectContaining({ type: 'reconport_variable' }),
      expect.objectContaining({ type: 'reconpass_variable' }),
    ]) }),
  ]));

  const state = {
    blocks: { languageVersion: 0, blocks: [{
      type: 'start_block',
      next: { block: {
        type: 'run_block',
        inputs: { launchParams: { block: {
          type: 'key_equals_value_pair',
          fields: { KEY: 'recon_port' },
          inputs: { VALUE_INPUT: { block: { type: 'reconport_variable' } } },
          next: { block: {
            type: 'key_equals_value_pair',
            fields: { KEY: 'recon_pass' },
            inputs: { VALUE_INPUT: { block: { type: 'reconpass_variable' } } },
          } },
        } } },
      } },
    }] },
  };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  expect(generateCode(workspace)).toBe('await run(executable, `recon_port=${reconPort} recon_pass=${reconPassword}`);\n');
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

test('Download File preserves the selected attachment when multiple files share a name', () => {
  setWorkspaceServerContext(workspace, { serverLibraryFiles: [
    { id: 14, name: 'Server package', originalFilename: 'server.zip' },
    { id: 22, name: 'Server package', originalFilename: 'server.zip' },
  ] });
  expect(loadFromJSON(workspace, JSON.stringify({ blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: {
      type: 'download_library_file', fields: { LIBRARY_FILE_ID: '22' }, inputs: { DEST_PATH: text('packages') },
    } },
  }] } }))).toBe(true);
  expect(generateCode(workspace)).toBe('await downloadLibraryFile("22", `packages`);\n');
  setWorkspaceServerContext(workspace, { serverLibraryFiles: [{ id: 14, name: 'Server package', originalFilename: 'server.zip' }] });
  expect(generateCode(workspace)).toBe('await downloadLibraryFile("22", `packages`);\n');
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

test('launch arguments with legacy input names load and roundtrip', () => {
  const state = { blocks: { languageVersion: 0, blocks: [{
    type: 'start_block', next: { block: { type: 'run_block', inputs: {
      launchParams: { block: { type: 'launch_argument', inputs: {
        VALUE_INPUT: { block: { type: 'text_compose', extraState: { itemCount: 1 }, inputs: {
          VALUE_INPUT: { shadow: { type: 'text_literal', fields: { VALUE: 'halo://join/example' } } },
        } } },
      } } },
    } } },
  }] } };
  expect(loadFromJSON(workspace, JSON.stringify(state))).toBe(true);
  const code = generateCode(workspace);
  expect(code).toContain('halo://join/example');
  const saved = Blockly.serialization.workspaces.save(workspace);
  expect(loadFromJSON(workspace, JSON.stringify(saved))).toBe(true);
  expect(generateCode(workspace)).toBe(code);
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
