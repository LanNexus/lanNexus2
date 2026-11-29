import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import express from 'express';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { JobRunner } from '../../../agent/src/core/job-runner';
import { AgentLogger } from '../../../agent/src/logger';
import { ServerClient } from '../../../agent/src/api/server-client';
import { lifecycleCommandSchema, type LifecycleCommand } from '../../../agent/src/api/lifecycle-protocol';

const root = process.env.SCRIPT_ISOLATION_TEST_ROOT;
assert(root?.startsWith('/tmp/opencode/'));
const app = express();
app.use(express.json());
const http = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => http.once('listening', resolve));
const address = http.address();
assert(address && typeof address === 'object');
const origin = `http://127.0.0.1:${address.port}`;
process.env.AGENT_ACCESS_URL = origin;
process.env.APP_URL = origin;
process.env.GAMEDIG_SSRF_DENY_PRIVATE = 'false';

// The sleep executable has no UDP protocol. Retain metadata fallback coverage
// while replacing only the external GameDig response.
const gamedig = await import('gamedig');
mock.module('gamedig', () => ({ ...gamedig, GameDig: { query: async () => ({
  name: 'Script isolation server', queryPort: 27015, players: [], bots: [],
  numplayers: 0, maxplayers: 8,
}) } }));

const { db } = await import('@/db/client');
const { agents, games, servers, users } = await import('@/db/schema');
const { hashToken } = await import('@/auth/crypto');
const { createSession } = await import('@/auth/session');
const { serversRouter } = await import('@/modules/servers/servers.routes');
const { errorHandler } = await import('@/middleware/error');
const { initWebSocketServer } = await import('@/ws');
const { initAgentWebSocketServer } = await import('@/ws/agent');
const { installWebSocketUpgradeDispatcher } = await import('@/ws/upgrade');

// Only this disposable executable runs; no installed game or private config is needed.
const zip = new AdmZip();
zip.addFile('server.sh', Buffer.from('#!/bin/sh\nexec sleep 60\n'), '', 0o100755);
zip.addFile('server.cfg', Buffer.from('default-extraction'));
const archive = zip.toBuffer();
const checksum = new Bun.CryptoHasher('sha256').update(archive).digest('hex');
app.get('/uploads/servers/archives/script-isolation.zip', (_req, res) => res.end(archive));
app.use('/api/v1/servers', serversRouter);
app.use(errorHandler);
const userWss = initWebSocketServer();
const agentWss = initAgentWebSocketServer();
installWebSocketUpgradeDispatcher(http, userWss, agentWss);

const token = crypto.randomUUID();
const [host] = await db.insert(agents).values({ name: 'Script isolation host', os: 'linux',
  ip: '127.0.0.1', token: hashToken(token) }).returning();
assert(host);
const dataDir = path.join(root, 'agent');
const config = { server: origin, dataDir, root: dataDir, name: host.name, port: 3001,
  token, ip: '127.0.0.1', interval: 60_000, logLevel: 'error' as const, allowInsecureExecution: true };
const logger = new AgentLogger({ dataDir, level: 'error', console: false });
const client = new ServerClient(config, logger, { serverUrl: origin, agentId: host.id, token, name: host.name });
const runner = new JobRunner(config, logger, client);
const commands: LifecycleCommand[] = [];
const transportErrors: unknown[] = [];
let execute = false;
const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws/agent', {
  headers: { Authorization: `Bearer ${token}` },
});
socket.on('error', error => transportErrors.push(error));
socket.on('message', raw => {
  void (async () => {
    const message = JSON.parse(String(raw));
    if (message.type !== 'agent:command') return;
    const command = lifecycleCommandSchema.parse(message.payload);
    commands.push(command);
    const result = execute ? await runner.accept(command) : { accepted: true };
    assert.equal(result.accepted, true);
    socket.send(JSON.stringify({ type: 'agent:command:ack', payload: {
      version: 1, commandId: command.commandId, agentId: host.id, ...result,
    } }));
  })().catch(error => transportErrors.push(error));
});

async function eventually(predicate: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 8_000;
  while (!await predicate()) {
    assert.deepEqual(transportErrors, [], 'agent transport errors');
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await Bun.sleep(10);
  }
}

try {
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  socket.send(JSON.stringify({ type: 'agent:hello', payload: { capabilities: ['lifecycle:v1'] } }));
  // Ping/pong is an ordered transport barrier after capability advertisement.
  await new Promise<void>(resolve => { socket.once('pong', () => resolve()); socket.ping(); });
  const [admin] = await db.insert(users).values({ email: 'script-isolation@example.test', role: 'admin' }).returning();
  assert(admin);
  const session = await createSession(admin.id);
  const gameId = crypto.randomUUID();
  const operations = ['install', 'uninstall', 'play', 'stop', 'query'] as const;
  const gameScripts = Object.fromEntries(operations.flatMap(operation => [
    [operation, `await createFile(installPath, 'game-${operation}-executed', ['CLIENT_GAME_SENTINEL']); throw new Error('CLIENT_GAME_SENTINEL');`],
    [`${operation}Blockly`, { blocks: { languageVersion: 0, blocks: [
      { type: 'start', id: `CLIENT_GAME_SENTINEL_${operation}`, next: { block: { type: 'text_print' } } },
    ] } }],
  ]));
  await db.insert(games).values({ id: gameId, name: 'Client game with unrelated scripts',
    type: 'archive', executable: 'server.sh', gamedigType: 'minecraft', queryPort: 27015, ...gameScripts });
  let expectedConfig: Record<string, unknown> = Object.fromEntries([
    ['enabled', false], ['port', 0], ['label', ''], ['optional', null],
    ['nested', { players: [0, false, '', null], options: { mode: 'coop' } }],
    ['__proto__', { ownValue: 'saved prototype-like key' }],
  ]);
  const [created] = await db.insert(servers).values({ name: 'Dedicated instance', gameId, agentId: host.id,
    serverConfig: expectedConfig,
    serverConfigFields: [{ key: 'enabled', type: 'boolean' }, { key: 'port', type: 'number' },
      { key: 'definition_only', type: 'text' }],
    archive: '/uploads/servers/archives/script-isolation.zip', archiveChecksum: checksum }).returning();
  assert(created);
  async function row() {
    const [value] = await db.select().from(servers).where(eq(servers.id, created.id));
    assert(value);
    return value;
  }
  async function trigger(operation: 'install' | 'uninstall' | 'start' | 'stop') {
    // Capture-only acknowledgments do not execute or report completion. Each
    // payload assertion is independent; do not carry optimistic stopping state
    // into the next round and expect the duplicate-start guard to ignore it.
    if (!execute) {
      await db.update(servers).set({ status: operation === 'stop' ? 'running' : 'stopped',
        pid: null, installStatus: 'idle', isInstalled: true })
        .where(eq(servers.id, created.id));
    }
    const count = commands.length;
    const response = await fetch(`${origin}/api/v1/servers/${created.id}/${operation}`, {
      method: 'POST', headers: { Cookie: `session=${session.token}` },
    });
    assert.equal(response.status, 202, await response.text());
    await eventually(() => commands.length === count + 1, `${operation} command`);
    const command = commands[count]!;
    assert.equal(command.operation, operation);
    assert.equal(command.serverId, created.id);
    assert.equal(command.input.executable, 'server.sh');
    assert.equal(command.input.gamedig_type, 'minecraft');
    assert.equal(command.input.query_port, 27015);
    assert.deepEqual(command.input.server_config, expectedConfig,
      `${operation} must forward saved config values unchanged, not field definitions`);
    assert(Object.hasOwn(command.input.server_config as object, '__proto__'),
      `${operation} must retain an own prototype-like config key`);
    assert(!Object.hasOwn(command.input.server_config as object, 'definition_only'),
      `${operation} must not synthesize values from field definitions`);
    assert(!JSON.stringify(command).includes('CLIENT_GAME_SENTINEL'), 'game code/workspaces must never be forwarded');
    return command;
  }
  // All five game operations are populated, including query, which has no lifecycle route.
  // All four dispatched operations must carry only their dedicated server fields.
  for (const operation of ['install', 'start', 'stop', 'uninstall'] as const) {
    const key = operation === 'start' ? 'play' : operation;
    const command = await trigger(operation);
    assert.equal(command.input[`${key}_script`], null);
    assert.equal(command.input[`${key}_blockly`], null);
  }
  const serverScripts = Object.fromEntries(operations.flatMap(operation => [
    [operation, `SERVER_ONLY_${operation}`],
    [`${operation}Blockly`, { source: `SERVER_ONLY_${operation}` }],
  ]));
  await db.update(servers).set(serverScripts).where(eq(servers.id, created.id));
  for (const operation of ['install', 'start', 'stop', 'uninstall'] as const) {
    const key = operation === 'start' ? 'play' : operation;
    const command = await trigger(operation);
    assert.equal(command.input[`${key}_script`], `SERVER_ONLY_${key}`);
    assert.deepEqual(command.input[`${key}_blockly`], { source: `SERVER_ONLY_${key}` });
  }
  const beforeConfigEdit = await trigger('start');
  const previousConfig = expectedConfig;
  expectedConfig = { ...previousConfig, enabled: true, port: 27016, label: 'updated without regeneration' };
  const configEdit = await fetch(`${origin}/api/v1/servers/${created.id}`, {
    method: 'PATCH', headers: { Cookie: `session=${session.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverConfig: expectedConfig }),
  });
  assert.equal(configEdit.status, 200, await configEdit.text());
  const afterConfigEdit = await trigger('start');
  assert.deepEqual(beforeConfigEdit.input.server_config, previousConfig,
    'already dispatched commands retain their config snapshot');
  assert.equal(afterConfigEdit.input.play_script, beforeConfigEdit.input.play_script,
    'a config-only save must not require regenerated JavaScript');
  assert.deepEqual(afterConfigEdit.input.play_blockly, beforeConfigEdit.input.play_blockly,
    'a config-only save must not rewrite the saved workspace');
  // Switch from capture-only transport to real credential-free worker execution.
  await db.update(servers).set({ ...Object.fromEntries(operations.flatMap(operation => [
    [operation, null], [`${operation}Blockly`, null],
  ])), status: 'stopped', installStatus: 'idle', isInstalled: false }).where(eq(servers.id, created.id));
  execute = true;
  const instance = path.join(dataDir, 'instances', new Bun.CryptoHasher('sha256').update(origin).digest('hex'),
    String(host.id), String(created.id));
  await trigger('install');
  await eventually(async () => (await row()).isInstalled, 'default archive extraction');
  assert.equal(await Bun.file(path.join(instance, 'server.cfg')).text(), 'default-extraction');
  assert.equal(await Bun.file(path.join(instance, 'private.cfg')).exists(), false);
  await trigger('start');
  await eventually(async () => (await row()).status === 'running', 'default executable start');
  const pid = (await row()).pid;
  assert(pid && pid > 0);
  await trigger('stop');
  await eventually(async () => (await row()).status === 'stopped', 'default managed-process stop');
  assert.equal((await row()).pid, null);
  await eventually(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 'managed process exit');
  for (const operation of operations) {
    assert.equal(await Bun.file(path.join(instance, `game-${operation}-executed`)).exists(), false);
  }
  assert.equal(await Bun.file(path.join(instance, 'private.cfg')).exists(), false);
  await trigger('uninstall');
  await eventually(async () => !(await row()).isInstalled, 'default uninstall report');
  await eventually(async () => !(await Bun.file(path.join(instance, 'server.cfg')).exists()), 'default instance removal');
  assert.deepEqual(transportErrors, []);
} finally {
  await runner.close();
  client.close();
  await logger.close();
  socket.terminate();
  for (const connection of agentWss.clients) connection.terminate();
  for (const connection of userWss.clients) connection.terminate();
  await Promise.all([new Promise<void>(resolve => agentWss.close(() => resolve())),
    new Promise<void>(resolve => userWss.close(() => resolve()))]);
  http.closeAllConnections();
  await new Promise<void>(resolve => http.close(() => resolve()));
}
