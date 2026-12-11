import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('MCP Before Launch is game-only, raw, atomic, and invalidates launch revisions', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'mcp-pre-play-'));
  const child = Bun.spawn([process.execPath, '--eval', `
    import assert from 'node:assert/strict';
    import { eq } from 'drizzle-orm';
    import { createApp } from './src/app';
    import { db } from './src/db/client';
    import { games, servers } from './src/db/schema';
    import { Client } from '@modelcontextprotocol/sdk/client/index.js';
    import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

    db.insert(games).values({ id: 'hook-game', name: 'Hook Game', type: 'Custom',
      play: 'await playCommand();', join: 'await joinCommand();', install: 'await installCommand();' }).run();
    const server = db.insert(servers).values({ name: 'Server', gameId: 'hook-game', play: 'serverPlay();' }).returning().get();
    const listener = createApp().listen(0, '127.0.0.1');
    await new Promise(resolve => listener.once('listening', resolve));
    const client = new Client({ name: 'pre-play-test', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + listener.address().port + '/api/v1/mcp/blockly'), {
      requestInit: { headers: { authorization: 'Bearer ' + process.env.MCP_BLOCKLY_TOKEN } },
    });
    async function tool(name, args) {
      const response = await client.callTool({ name, arguments: args });
      return { isError: response.isError, value: response.isError ? response.content[0].text : JSON.parse(response.content[0].text) };
    }
    const target = operation => ({ kind: 'game', id: 'hook-game', operation });
    const read = async operation => (await tool('get_blockly_script', target(operation))).value;
    const row = () => db.select().from(games).where(eq(games.id, 'hook-game')).get();
    const emptyWorkspace = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block' }] } };
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      for (const name of ['get_blockly_script', 'update_blockly_script', 'list_block_types']) {
        assert.ok(tools.tools.find(tool => tool.name === name).inputSchema.properties.operation.enum.includes('prePlay'));
      }
      const originalServer = db.select().from(servers).where(eq(servers.id, server.id)).get();
      for (const id of [String(server.id), 'invalid-id', '999999']) {
        for (const name of ['get_blockly_script', 'update_blockly_script']) {
          const rejected = await tool(name, { kind: 'server', id, operation: 'prePlay', expectedRevision: '0'.repeat(64), workspace: emptyWorkspace });
          assert.equal(rejected.isError, true);
          assert.match(rejected.value, /only available for games/i);
        }
      }
      assert.equal((await tool('list_block_types', { kind: 'server', operation: 'prePlay' })).isError, true);
      assert.deepEqual(db.select().from(servers).where(eq(servers.id, server.id)).get(), originalServer);
      const before = { play: await read('play'), join: await read('join'), install: await read('install') };
      const hook = await read('prePlay');
      assert.equal(hook.script, null);
      assert.equal(hook.workspace, null);
      const saved = await tool('update_blockly_script', { ...target('prePlay'), expectedRevision: hook.revision, workspace: emptyWorkspace });
      assert.equal(saved.isError, undefined);
      assert.equal(saved.value.script, row().prePlay);
      assert.deepEqual(saved.value.workspace, emptyWorkspace);
      assert.equal(row().play, before.play.script);
      assert.equal(row().join, before.join.script);
      assert.equal(row().install, before.install.script);
      assert.equal((await read('install')).revision, before.install.revision);
      for (const operation of ['play', 'join']) {
        assert.notEqual((await read(operation)).revision, before[operation].revision);
        const stale = await tool('update_blockly_script', { ...target(operation), expectedRevision: before[operation].revision, workspace: emptyWorkspace });
        assert.equal(stale.isError, true);
        assert.match(stale.value, /changed/i);
      }
      for (const field of ['prePlay', 'prePlayBlockly']) {
        const revisions = { play: await read('play'), join: await read('join') };
        db.update(games).set({ [field]: field === 'prePlay' ? 'await prepare();' : { blocks: { blocks: [] } } }).where(eq(games.id, 'hook-game')).run();
        for (const operation of ['play', 'join']) assert.notEqual((await read(operation)).revision, revisions[operation].revision);
      }
      assert.equal((await read('play')).script, before.play.script);
      assert.equal((await read('join')).script, before.join.script);
      for (const forbidden of [
        { type: 'get_or_start_server', enabled: false },
        { type: 'start_block', next: { block: { type: 'get_or_start_server', disabledReasons: ['MANUALLY_DISABLED'] } } },
        { type: 'run_block', inputs: { gameEXE: { shadow: { type: 'get_or_start_server' } } } },
        { type: 'not_a_real_block' },
      ]) {
        const current = await read('prePlay');
        const rejected = await tool('update_blockly_script', { ...target('prePlay'), expectedRevision: current.revision,
          workspace: { blocks: { blocks: [forbidden] } } });
        assert.equal(rejected.isError, true);
        assert.deepEqual(await read('prePlay'), current);
      }
      const hookWorkspace = { blocks: { blocks: [{ type: 'start_block', next: { block: {
        type: 'set_variable', fields: { VAR_NAME: 'SHARED_VALUE' },
        inputs: { VALUE: { block: { type: 'text_literal', fields: { VALUE: 'prepared' } } } },
      } } }] } };
      const hookCurrent = await read('prePlay');
      const hookSaved = await tool('update_blockly_script', { ...target('prePlay'), expectedRevision: hookCurrent.revision, workspace: hookWorkspace });
      assert.equal(hookSaved.isError, undefined);
      assert.match(hookSaved.value.script, /let SHARED_VALUE/);
      const catalog = await tool('list_block_types', { kind: 'game', operation: 'prePlay' });
      assert.equal(catalog.isError, undefined);
      for (const type of ['run_block', 'get_or_start_server']) assert.ok(!catalog.value.some(block => block.type === type));
      assert.ok(catalog.value.some(block => block.type === 'set_variable'));
      const launchWorkspace = { blocks: { blocks: [{ type: 'start_block', next: { block: {
        type: 'assign_variable', fields: { VAR_NAME: 'SHARED_VALUE' },
        inputs: { VALUE: { block: { type: 'get_variable', fields: { VAR_NAME: 'SHARED_VALUE' } } } },
      } } }] } };
      for (const operation of ['play', 'join']) {
        const current = await read(operation);
        assert.deepEqual(current.context, { launchVariables: ['SHARED_VALUE'] });
        const saved = await tool('update_blockly_script', { ...target(operation), expectedRevision: current.revision, workspace: launchWorkspace });
        assert.equal(saved.isError, undefined);
        assert.equal(saved.value.script, 'SHARED_VALUE = SHARED_VALUE;\\n');
        assert.equal(row()[operation], saved.value.script);
        assert.equal(row().prePlay, hookSaved.value.script);
      }
      assert.deepEqual((await read('prePlay')).context, {});
      assert.deepEqual((await read('install')).context, {});
      const serverState = await tool('get_blockly_script', { kind: 'server', id: String(server.id), operation: 'play' });
      assert.equal(serverState.value.context.launchVariables, undefined);
    } finally {
      await client.close();
      await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
    }
  `], {
    cwd: path.join(import.meta.dir, '..'),
    env: { ...process.env, DATABASE_PATH: path.join(root, 'test.sqlite'), NODE_ENV: 'test', LOG_LEVEL: 'error',
      MCP_BLOCKLY_TOKEN: 'test-only-token-0123456789-abcdefgh', UDP_DISCOVERY_ENABLED: 'false' },
    stdout: 'pipe', stderr: 'pipe',
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
  } finally {
    clearTimeout(timer);
    child.kill();
    rmSync(root, { recursive: true, force: true });
  }
}, 35000);