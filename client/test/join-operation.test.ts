import { describe, expect, test } from 'bun:test';
import { validateWorkspaceOperation } from '../src/blocky/operation-context';
import { createToolboxConfig } from '../src/blocky/toolboxes';
import { generateHeadlessCode, getHeadlessBlockCatalog } from '../src/blocky/workspace';

describe('Join workspace validation', () => {
    test('rejects acquisition blocks including nested and disabled states', () => {
        for (const block of [
            { type: 'get_or_start_server' },
            { type: 'start', next: { block: { type: 'get_or_start_server', disabled: true } } },
            { type: 'run_block', inputs: { ARG: { shadow: { type: 'get_or_start_server' } } } },
        ]) {
            const state = { blocks: { blocks: [block] } };
            expect(() => validateWorkspaceOperation(state, 'join')).toThrow('cannot contain');
            expect(() => validateWorkspaceOperation(state, 'play')).not.toThrow();
        }
    });

    test('allows empty workspaces and existing connection blocks', () => {
        expect(() => validateWorkspaceOperation({}, 'join')).not.toThrow();
        expect(() => validateWorkspaceOperation({ blocks: { blocks: [
            { type: 'run_block' }, { type: 'game_server_ip' },
            { type: 'game_server_port' }, { type: 'game_server_address' },
        ] } }, 'join')).not.toThrow();
    });
});

test('game toolboxes omit server acquisition while retaining connection variables', () => {
    for (const editorType of ['game', 'both'] as const) {
        const config = createToolboxConfig({ editorType, operation: 'join' });
        const categories = (config as { contents: Array<{ name: string }> }).contents;
        expect(categories.map((category) => category.name)).toEqual(['Run', 'Agent', editorType === 'game' ? 'Variables' : 'Vars']);
        const toolbox = JSON.stringify(config);
        expect(toolbox).not.toContain('get_or_start_server');
        expect(toolbox).not.toContain('run_command');
        for (const type of ['run_block', 'game_server_ip', 'game_server_port', 'game_server_address', 'gameexe_variable', 'username_variable']) {
            expect(toolbox).toContain(type);
        }
    }
    const playToolbox = JSON.stringify(createToolboxConfig({ editorType: 'game', operation: 'play' }));
    expect(playToolbox).not.toContain('get_or_start_server');
    expect(playToolbox).not.toContain('"name":"File"');
    expect(playToolbox).not.toContain('"name":"Text"');
    expect(playToolbox).toContain('get_variable');
    expect(playToolbox).toContain('assign_variable');
    const combinedPlayToolbox = JSON.stringify(createToolboxConfig({ editorType: 'both', operation: 'play' }));
    expect(combinedPlayToolbox).toContain('run_command');
    expect(combinedPlayToolbox).not.toContain('get_or_start_server');
    expect(JSON.stringify(getHeadlessBlockCatalog('game', 'join'))).not.toContain('get_or_start_server');
});

test('headless Join compilation rejects disabled acquisition before generation', () => {
    expect(() => generateHeadlessCode({ blocks: { blocks: [
        { type: 'get_or_start_server', disabled: true },
    ] } }, {}, 'join')).toThrow('cannot contain');
});

test('Join Run uses injected bare connection variables without server acquisition', async () => {
    const argument = (key: string, type: string, next?: object): object => ({
        type: 'key_value_pair', fields: { KEY: key }, inputs: { VALUE_INPUT: { block: { type } } },
        ...(next ? { next: { block: next } } : {}),
    });
    const workspace = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', next: { block: {
        type: 'run_block', inputs: { launchParams: { block:
            argument('--ip', 'game_server_ip', argument('--port', 'game_server_port', argument('--connect', 'game_server_address'))),
        } },
    } } }] } };
    const code = generateHeadlessCode(workspace, {}, 'join');
    expect(code).not.toContain('getOrStartServer');
    const calls: unknown[][] = [];
    let acquisitions = 0;
    const invoke = new Function('executable', 'gameServerIp', 'gameServerPort', 'run', 'getOrStartServer',
        `return (async () => { ${code} })();`);
    await invoke('client.exe', '192.168.1.20', 27015, (...args: unknown[]) => calls.push(args), () => acquisitions++);
    expect(calls).toEqual([['client.exe', { '--ip': '192.168.1.20', '--port': 27015, '--connect': '192.168.1.20:27015' }]]);
    expect(acquisitions).toBe(0);
});