import assert from 'node:assert/strict';
import express from 'express';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import type { WSEvent } from '@/ws/events';
import { Agent } from '../../../agent/src/core/agent';
import { AgentLogger } from '../../../agent/src/logger';
import { loadState } from '../../../agent/src/config';

// Bind first, then import controller modules: validated configuration must use
// this ephemeral origin for same-controller archive downloads.
const root = process.env.LIFECYCLE_TEST_ROOT;
assert(root && root.startsWith('/tmp/opencode/'));
const app = express();
app.use(express.json());
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert(address && typeof address === 'object');
const origin = `http://127.0.0.1:${address.port}`;
process.env.AGENT_ACCESS_URL = origin;
process.env.APP_URL = origin;

const { db } = await import('@/db/client');
const { agents, agentLogs, games, libraryFiles, serverLibraryFiles, servers, users } = await import('@/db/schema');
const { createSession } = await import('@/auth/session');
const { agentsRouter } = await import('@/modules/agents/agents.routes');
const { serversRouter } = await import('@/modules/servers/servers.routes');
const { gamesRouter } = await import('@/modules/games/games.routes');
const { libraryFilesRouter } = await import('@/modules/library-files/library-files.routes');
const { libraryFilePath } = await import('@/modules/library-files/library-files.storage');
const { errorHandler } = await import('@/middleware/error');
const { initWebSocketServer } = await import('@/ws');
const { initAgentWebSocketServer } = await import('@/ws/agent');
const { installWebSocketUpgradeDispatcher } = await import('@/ws/upgrade');

// A valid empty ZIP needs only the end-of-central-directory record. The
// generated install script creates our test server's configuration afterward.
const archive = Buffer.alloc(22);
archive.writeUInt32LE(0x06054b50);
const checksum = new Bun.CryptoHasher('sha256').update(archive).digest('hex');
app.get('/uploads/servers/archives/lifecycle-test.zip', (_req, res) => res.end(archive));
app.use('/api/v1/agents', agentsRouter);
app.use('/api/v1/servers', serversRouter);
app.use('/api/v1/games', gamesRouter);
app.use('/api/v1/library-files', libraryFilesRouter);
app.use(errorHandler);
const userWss = initWebSocketServer();
const agentWss = initAgentWebSocketServer();
installWebSocketUpgradeDispatcher(server, userWss, agentWss);

const dataDir = path.join(root, 'agent');
const logger = new AgentLogger({ dataDir, level: 'error', console: false });
// Registration advertises the configured health port and validates it as a
// real TCP port. Reserve an ephemeral value rather than advertising port zero.
const healthProbe = Bun.serve({ hostname: '127.0.0.1', port: 0,
  fetch: () => new Response('') });
const healthPort = healthProbe.port;
healthProbe.stop(true);
assert(healthPort && healthPort > 0);
const agent = new Agent({ server: origin, port: healthPort, name: 'Lifecycle integration host',
  token: null, ip: '127.0.0.1', interval: 60_000, logLevel: 'error', dataDir,
  root: dataDir, allowInsecureExecution: true }, logger);

async function eventually(predicate: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 12_000;
  while (!(await predicate())) {
    if (Date.now() >= deadline) {
      // Select only lifecycle state: never include tokens, scripts, or logs
      // that could contain credentials printed by trusted administrator code.
      const state = await db.select({ id: servers.id, status: servers.status,
        installStatus: servers.installStatus, isInstalled: servers.isInstalled,
        autoStart: servers.autoStart, pid: servers.pid }).from(servers);
      throw new Error(`Timed out waiting for ${label}; lifecycle state=${JSON.stringify(state)}`);
    }
    await Bun.sleep(20);
  }
}

try {
  await agent.start();
  const state = loadState(dataDir);
  assert(state?.agentId && state.token);
  const agentId = state.agentId;
  // Persisted remote log proves the current authenticated hello/capability
  // exchange completed, rather than relying on an arbitrary startup sleep.
  await eventually(async () => {
    const logs = await db.select().from(agentLogs).where(eq(agentLogs.agentId, agentId));
    return logs.some(log => log.message.includes('Server acknowledged agent'));
  }, 'authenticated agent socket');
  const [host] = await db.select().from(agents).where(eq(agents.id, agentId));
  assert.equal(host?.status, 'online');
  const [admin] = await db.insert(users).values({ email: 'lifecycle@example.test', role: 'admin' }).returning();
  assert(admin);
  const session = await createSession(admin.id);
  const [moderator, player] = await db.insert(users).values([
    { email: 'moderator@example.test', role: 'moderator' },
    { email: 'player@example.test', role: 'user' },
  ]).returning();
  assert(moderator && player);
  const moderatorSession = await createSession(moderator.id);
  const playerSession = await createSession(player.id);
  const moderatorEvents: WSEvent[] = [];
  const moderatorSocket = new WebSocket(`${origin.replace('http:', 'ws:')}/ws`, {
    headers: { Cookie: `session=${moderatorSession.token}` },
  });
  moderatorSocket.on('message', (message) => moderatorEvents.push(JSON.parse(message.toString())));
  await eventually(async () => moderatorEvents.some((event) => event.type === 'connection:ready'), 'moderator socket');
  const gameId = crypto.randomUUID();
  await db.insert(games).values({ id: gameId, name: 'Lifecycle integration game', type: 'archive', gamedigType: null });
  const [created] = await db.insert(servers).values({
    name: 'Lifecycle integration instance', gameId, agentId, autoStart: true,
    archive: '/uploads/servers/archives/lifecycle-test.zip', archiveChecksum: checksum,
    install: `await createFile(installPath, 'server.cfg', ['configured']);`,
    play: `await appendFile(installPath, 'starts.txt', ['started\\n']); await runCommand('exec sleep 60', installPath, { detached: true, newWindow: true });`,
    playBlockly: { blocks: { blocks: [] } },
    serverConfigFields: [{ key: 'visible', type: 'text' }],
    serverConfig: { visible: 'old', retained: true },
  }).returning();
  assert(created);
  const serverId = created.id;
  const instance = path.join(dataDir, 'instances', new Bun.CryptoHasher('sha256').update(origin).digest('hex'),
    String(agentId), String(serverId));
  async function row() {
    const [value] = await db.select().from(servers).where(eq(servers.id, serverId));
    assert(value);
    return value;
  }
  const serverUrl = `${origin}/api/v1/servers/${serverId}`;
  function request(suffix: string, method: string, token: string, payload?: object) {
    return fetch(`${serverUrl}${suffix}`, {
      method, headers: { Cookie: `session=${token}`, 'Content-Type': 'application/json' },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
  }
  async function trigger(operation: string, token = moderatorSession.token) {
    const response = await request(`/${operation}`, 'POST', token);
    const body = await response.json();
    assert.equal(response.status, 202, `${operation}: ${JSON.stringify(body)}`);
    if (token === moderatorSession.token) {
      assert.equal(body.play, null);
      assert.equal(body.playBlockly, null);
    }
  }
  const adminDetail = await request('', 'GET', session.token);
  assert.equal((await adminDetail.json()).play, created.play);
  const modDetail = await request('', 'GET', moderatorSession.token);
  assert.equal((await modDetail.json()).play, null);
  const modified = await request('/configuration', 'PATCH', moderatorSession.token,
    { serverConfig: { visible: 'new', retained: false, unexpected: 'value' } });
  assert.equal(modified.status, 200);
  assert.deepEqual((await modified.json()).serverConfig, { visible: 'new', retained: true });
  await eventually(async () => moderatorEvents.some((event) => event.type === 'server:updated' && event.payload.id === serverId),
    'moderator server update');
  const configEvent = moderatorEvents.find((event) => event.type === 'server:updated' && event.payload.id === serverId);
  assert(configEvent?.type === 'server:updated');
  assert.equal(configEvent.payload.play, null);
  assert.equal(configEvent.payload.playBlockly, null);
  assert.equal((await request('/configuration', 'PATCH', moderatorSession.token, { serverConfig: {}, play: '' })).status, 400);
  assert.equal((await request('', 'PATCH', moderatorSession.token, { play: '' })).status, 403);
  assert.equal((await request('/configuration', 'PATCH', playerSession.token, { serverConfig: {} })).status, 403);
  assert.equal((await request('/configs/1/content', 'GET', playerSession.token)).status, 403);
  assert.equal((await request('/configs/1/content', 'GET', moderatorSession.token)).status, 404);
  assert.equal((await request('/start', 'POST', playerSession.token)).status, 403);
  assert.equal((await request('/restart', 'POST', playerSession.token)).status, 403);
  await trigger('install', session.token);
  await eventually(async () => (await row()).status === 'running', 'install auto-start reaching running');
  const running = await row();
  assert.equal(running.isInstalled, true);
  assert.equal(running.installStatus, 'idle');
  assert.equal(running.autoStart, false, 'autoStart is consumed before dispatch');
  assert(running.pid && running.pid > 0);
  assert.equal(await Bun.file(path.join(instance, 'server.cfg')).text(), 'configured');
  assert.equal(await Bun.file(path.join(instance, 'starts.txt')).text(), 'started\n');

  await trigger('restart');
  await eventually(async () => {
    const current = await row();
    return current.status === 'running' && current.pid !== running.pid;
  }, 'restart stopped the old process and started a new one');
  assert.equal(await Bun.file(path.join(instance, 'starts.txt')).text(), 'started\nstarted\n');

  await db.update(servers).set({ stop: 'throw new Error("intentional stop failure");' }).where(eq(servers.id, serverId));
  await trigger('restart');
  await eventually(async () => (await row()).status === 'stopped', 'failed stop cleanup was reported');
  assert.equal(await Bun.file(path.join(instance, 'starts.txt')).text(), 'started\nstarted\n');
  await db.update(servers).set({ stop: null }).where(eq(servers.id, serverId));
  await trigger('start');
  await eventually(async () => (await row()).status === 'running', 'explicit start after a failed restart');
  await trigger('stop');
  await eventually(async () => (await row()).status === 'stopped', 'managed process stopped');
  assert.equal((await row()).pid, null);
  // Repeated successful install reports after stopping used to re-trigger
  // autoStart. Exercise concurrent retries through real agent-auth middleware.
  const retries = await Promise.all(Array.from({ length: 3 }, () =>
    fetch(`${origin}/api/v1/servers/${serverId}/install-status`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ isInstalled: true, installStatus: 'idle' }),
    })));
  for (const response of retries) {
    assert.equal(response.status, 200, await response.text());
  }
  assert.equal((await row()).autoStart, false);
  assert.equal((await row()).status, 'stopped', 'install-status retries must not schedule another start');
  assert.equal(await Bun.file(path.join(instance, 'starts.txt')).text(), 'started\nstarted\nstarted\n');

  await trigger('reinstall');
  await eventually(async () => (await row()).isInstalled, 'reinstall completed');
  assert.equal((await row()).status, 'stopped');
  assert.equal(await Bun.file(path.join(instance, 'server.cfg')).text(), 'configured');
  assert.equal(await Bun.file(path.join(instance, 'starts.txt')).exists(), false, 'reinstall replaced the installation');

  await trigger('uninstall');
  await eventually(async () => !(await row()).isInstalled, 'uninstall reported');
  await eventually(async () => !(await Bun.file(path.join(instance, 'server.cfg')).exists()), 'installation removed');
  await eventually(async () => {
    const logs = await db.select().from(agentLogs).where(eq(agentLogs.agentId, agentId));
    return logs.some(log => log.message.includes('op=uninstall] completed'));
  }, 'uninstall completion received by real controller');
  assert.equal((await row()).installStatus, 'idle');

  const storedFilename = `${crypto.randomUUID()}.zip`;
  const filePath = libraryFilePath(storedFilename);
  assert(filePath);
  await Bun.write(filePath, archive, { createPath: true });
  try {
    const [file] = await db.insert(libraryFiles).values({
      name: 'Dedicated server package', description: '', os: 'any',
      storedFilename, originalFilename: 'package.zip', size: archive.length,
    }).returning();
    assert(file);
    await db.insert(serverLibraryFiles).values({ serverId, libraryFileId: file.id });
    await db.update(games).set({ archive: '/uploads/games/archives/not-used-by-file-install.zip' }).where(eq(games.id, gameId));
    await db.update(servers).set({
      archive: null,
      archiveChecksum: null,
      install: `await downloadLibraryFile("${file.id}", "packages");`,
    }).where(eq(servers.id, serverId));

    const response = await fetch(`${origin}/api/v1/games/${gameId}/get-or-start`, {
      method: 'POST', headers: { Cookie: `session=${session.token}` },
    });
    assert.equal(response.status, 202, await response.text());
    await eventually(async () => (await row()).status === 'running', 'archive-free install reaching running');
    assert.equal((await row()).isInstalled, true);
    assert.equal((await row()).archive, null);
    assert.deepEqual(Buffer.from(await Bun.file(path.join(instance, 'packages', 'package.zip')).arrayBuffer()), archive);
    assert.equal(await Bun.file(path.join(instance, '.package.zip')).exists(), false);
  } finally {
    await Bun.file(filePath).delete();
  }
} finally {
  await agent.stop();
  for (const socket of agentWss.clients) socket.terminate();
  for (const socket of userWss.clients) socket.terminate();
  await Promise.all([new Promise<void>(resolve => agentWss.close(() => resolve())),
    new Promise<void>(resolve => userWss.close(() => resolve()))]);
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}
