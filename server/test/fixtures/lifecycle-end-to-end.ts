import assert from 'node:assert/strict';
import express from 'express';
import path from 'node:path';
import { eq } from 'drizzle-orm';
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
const { agents, agentLogs, games, servers, users } = await import('@/db/schema');
const { createSession } = await import('@/auth/session');
const { agentsRouter } = await import('@/modules/agents/agents.routes');
const { serversRouter } = await import('@/modules/servers/servers.routes');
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
  const gameId = crypto.randomUUID();
  await db.insert(games).values({ id: gameId, name: 'Lifecycle integration game', type: 'archive', gamedigType: null });
  const [created] = await db.insert(servers).values({
    name: 'Lifecycle integration instance', gameId, agentId, autoStart: true,
    archive: '/uploads/servers/archives/lifecycle-test.zip', archiveChecksum: checksum,
    install: `await createFile(installPath, 'server.cfg', ['configured']);`,
    play: `await appendFile(installPath, 'starts.txt', ['started\\n']); await runCommand('exec sleep 60', installPath, { detached: true, newWindow: true });`,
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
  async function trigger(operation: string) {
    const response = await fetch(`${origin}/api/v1/servers/${serverId}/${operation}`, {
      method: 'POST', headers: { Cookie: `session=${session.token}` },
    });
    const body = await response.text();
    assert.equal(response.status, 202, `${operation}: ${body}`);
  }
  await trigger('install');
  await eventually(async () => (await row()).status === 'running', 'install auto-start reaching running');
  const running = await row();
  assert.equal(running.isInstalled, true);
  assert.equal(running.installStatus, 'idle');
  assert.equal(running.autoStart, false, 'autoStart is consumed before dispatch');
  assert(running.pid && running.pid > 0);
  assert.equal(await Bun.file(path.join(instance, 'server.cfg')).text(), 'configured');
  assert.equal(await Bun.file(path.join(instance, 'starts.txt')).text(), 'started\n');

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
  assert.equal(await Bun.file(path.join(instance, 'starts.txt')).text(), 'started\n');

  await trigger('uninstall');
  await eventually(async () => !(await row()).isInstalled, 'uninstall reported');
  await eventually(async () => !(await Bun.file(path.join(instance, 'server.cfg')).exists()), 'installation removed');
  await eventually(async () => {
    const logs = await db.select().from(agentLogs).where(eq(agentLogs.agentId, agentId));
    return logs.some(log => log.message.includes('op=uninstall] completed'));
  }, 'uninstall completion received by real controller');
  assert.equal((await row()).installStatus, 'idle');
} finally {
  await agent.stop();
  for (const socket of agentWss.clients) socket.terminate();
  for (const socket of userWss.clients) socket.terminate();
  await Promise.all([new Promise<void>(resolve => agentWss.close(() => resolve())),
    new Promise<void>(resolve => userWss.close(() => resolve()))]);
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}
