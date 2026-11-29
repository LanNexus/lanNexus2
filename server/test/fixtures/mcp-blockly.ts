import assert from 'node:assert/strict';
import { createApp } from '../../src/app';
import { db } from '../../src/db/client';
import { games, servers, serverConfigs } from '../../src/db/schema';
import { eq } from 'drizzle-orm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { validateWorkspaceOperation } from '../../src/modules/mcp/blockly-compiler';

assert.throws(() => validateWorkspaceOperation({ blocks: [{ type: 'get_or_start_server', enabled: false }] }, 'join'), /cannot contain/);
assert.doesNotThrow(() => validateWorkspaceOperation({}, 'join'));

const token = process.env.MCP_BLOCKLY_TOKEN!;
db.insert(games).values({ id: 'mcp-game', name: 'Test Game', type: 'Custom', status: 'Published' }).run();
const serverRow = db.insert(servers).values({ name: 'Test Server', gameId: 'mcp-game' }).returning().get()!;
const listener = createApp().listen(0, '127.0.0.1');
await new Promise<void>((resolve) => listener.once('listening', resolve));
const address = listener.address();
if (!address || typeof address === 'string') throw new Error('No test port');
const url = `http://127.0.0.1:${address.port}/api/v1/mcp/blockly`;
const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` };
let messageId = 0;
async function request(method: string, params: Record<string, unknown> = {}) {
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++messageId, method, params }) });
  assert.equal(response.status, 200);
  const body = await response.json() as { result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[] }; error?: unknown };
  assert.equal(body.error, undefined);
  return body.result!;
}
async function tool(name: string, args: Record<string, unknown>) {
  const response = await request('tools/call', { name, arguments: args });
  return { ...response, value: response.isError ? response.content?.[0]?.text : JSON.parse(response.content?.[0]?.text ?? 'null') };
}

try {
  assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, origin: 'https://attacker.example' }, body: '{}' })).status, 403);
  assert.equal((await fetch(url, { headers })).status, 405);
  const client = new Client({ name: 'integration-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  try {
    assert.ok((await client.listTools()).tools.some((entry) => entry.name === 'get_blockly_script'));
    const listed = await client.callTool({ name: 'list_script_targets', arguments: { kind: 'game' } });
    assert.equal(listed.isError, undefined);
  } finally { await client.close(); }
  const initialized = await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.ok(initialized);
  const tools = (await request('tools/list')).tools!.map((item) => item.name);
  assert.deepEqual(tools.sort(), ['get_blockly_script', 'list_block_types', 'list_script_targets', 'update_blockly_script']);
  const catalog = await tool('list_block_types', { kind: 'game' });
  assert.ok(catalog.value.some((entry: { type: string }) => entry.type === 'bigint_value'));
  assert.ok(catalog.value.some((entry: { type: string }) => entry.type === 'start_block'));
  const operation = catalog.value.find((entry: { type: string }) => entry.type === 'bigint_operation');
  assert.ok(operation.inputs.some((input: { fields: { name: string; options?: unknown[] }[] }) =>
    input.fields.some((field) => field.name === 'OP' && field.options?.length)));
  const target = { kind: 'game', id: 'mcp-game', operation: 'play' };
  const current = (await tool('get_blockly_script', target)).value;
  assert.match(current.revision, /^[a-f0-9]{64}$/);
  const workspace = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', next: { block: { type: 'run_block' } } }] } };
  const updated = await tool('update_blockly_script', { ...target, expectedRevision: current.revision, workspace });
  assert.equal(updated.isError, undefined);
  assert.equal(updated.value.script, 'await run(executable, {});\n');
  assert.deepEqual(updated.value.workspace, workspace);
  assert.notEqual(updated.value.revision, current.revision);
  const stale = await tool('update_blockly_script', { ...target, expectedRevision: current.revision, workspace });
  assert.equal(stale.isError, true);
  assert.match(stale.value, /changed/i);
  assert.equal(db.select().from(games).where(eq(games.id, 'mcp-game')).get()!.play, updated.value.script);
  const joinTarget = { ...target, operation: 'join' };
  const joinCurrent = (await tool('get_blockly_script', joinTarget)).value;
  assert.equal(joinCurrent.script, null);
  const joinUpdated = await tool('update_blockly_script', { ...joinTarget, expectedRevision: joinCurrent.revision, workspace });
  assert.equal(joinUpdated.isError, undefined);
  assert.equal(joinUpdated.value.script, 'await run(executable, {});\n');
  assert.deepEqual(joinUpdated.value.workspace, workspace);
  assert.notEqual(joinUpdated.value.revision, joinCurrent.revision);
  assert.equal((await tool('update_blockly_script', { ...joinTarget, expectedRevision: joinCurrent.revision, workspace })).isError, true);
  for (const forbidden of [
    { type: 'get_or_start_server', enabled: false },
    { type: 'start_block', next: { block: { type: 'get_or_start_server', disabledReasons: ['MANUALLY_DISABLED'] } } },
    { type: 'run_block', inputs: { gameEXE: { shadow: { type: 'get_or_start_server' } } } },
  ]) {
    const rejected = await tool('update_blockly_script', { ...joinTarget, expectedRevision: joinUpdated.value.revision,
      workspace: { blocks: { blocks: [forbidden] } } });
    assert.equal(rejected.isError, true);
    assert.match(rejected.value, /cannot contain/i);
    assert.equal((await tool('get_blockly_script', joinTarget)).value.revision, joinUpdated.value.revision);
  }
  const joinCatalog = (await tool('list_block_types', { kind: 'game', operation: 'join' })).value;
  assert.ok(!joinCatalog.some((entry: { type: string }) => entry.type === 'get_or_start_server'));
  for (const type of ['run_block', 'game_server_ip', 'game_server_port', 'game_server_address']) {
    assert.ok(joinCatalog.some((entry: { type: string }) => entry.type === type));
  }
  const beforeServer = db.select().from(servers).where(eq(servers.id, serverRow.id)).get();
  for (const id of [String(serverRow.id), 'invalid-id']) {
    const invalidTarget = { kind: 'server', id, operation: 'join' };
    for (const name of ['get_blockly_script', 'update_blockly_script']) {
      const rejected = await tool(name, { ...invalidTarget, expectedRevision: joinCurrent.revision, workspace });
      assert.equal(rejected.isError, true);
      assert.match(rejected.value, /only available for games/i);
    }
  }
  assert.equal((await tool('list_block_types', { kind: 'server', operation: 'join' })).isError, true);
  assert.deepEqual(db.select().from(servers).where(eq(servers.id, serverRow.id)).get(), beforeServer);
  assert.equal(db.select().from(games).where(eq(games.id, 'mcp-game')).get()!.play, updated.value.script);
  const invalid = await tool('update_blockly_script', { ...target, expectedRevision: updated.value.revision,
    workspace: { blocks: { languageVersion: 0, blocks: [{ type: 'not_a_real_block' }] } } });
  assert.equal(invalid.isError, true);
  assert.equal(db.select().from(games).where(eq(games.id, 'mcp-game')).get()!.play, updated.value.script);
  const serverTarget = { kind: 'server', id: String(serverRow.id), operation: 'play' };
  const serverCurrent = (await tool('get_blockly_script', serverTarget)).value;
  db.insert(serverConfigs).values({ serverId: serverRow.id, name: 'server.cfg', filename: 'server.cfg',
    path: '/unused', url: '/uploads/servers/configs/server.cfg', size: 0 }).run();
  const staleContext = await tool('update_blockly_script', { ...serverTarget, expectedRevision: serverCurrent.revision, workspace });
  assert.equal(staleContext.isError, true);
  const refreshed = (await tool('get_blockly_script', serverTarget)).value;
  const serverWorkspace = { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', next: { block: {
    type: 'download_server_config', fields: { CONFIG_NAME: 'server.cfg' }, inputs: { DEST_PATH: { block: { type: 'text_literal', fields: { VALUE: '/server' } } } },
  } } }] } };
  const serverUpdated = await tool('update_blockly_script', { ...serverTarget, expectedRevision: refreshed.revision, workspace: serverWorkspace });
  assert.equal(serverUpdated.value.script, 'await downloadServerConfig("server.cfg", `/server`, "server.cfg", "/uploads/servers/configs/server.cfg");\n');
  assert.equal(db.select().from(servers).where(eq(servers.id, serverRow.id)).get()!.play, serverUpdated.value.script);
} finally {
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
}