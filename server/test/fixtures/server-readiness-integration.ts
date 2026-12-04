import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import express from 'express';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';

// Separate processes isolate the actual DB singleton, timers and network mock.
const scenario = process.env.READINESS_SCENARIO;
const gamedig = await import('gamedig');
let calls = 0;
const answer = { name: 'Disposable game server', queryPort: 27015, players: [],
  bots: [], numplayers: 0, maxplayers: 8, connect: 'untrusted.example:1234' };
let query: () => Promise<typeof answer> = async () => { throw new Error('No game protocol response'); };
mock.module('gamedig', () => ({ ...gamedig, GameDig: { query: async () => {
  calls++;
  return query();
} } }));

const app = express();
app.use(express.json());
const http = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => http.once('listening', resolve));
const address = http.address();
assert(address && typeof address === 'object');
const origin = `http://127.0.0.1:${address.port}`;
process.env.APP_URL = origin;
process.env.AGENT_ACCESS_URL = origin;

const { db } = await import('@/db/client');
const { agents, games, servers, users } = await import('@/db/schema');
const { hashToken } = await import('@/auth/crypto');
const { createSession } = await import('@/auth/session');
const { serversRouter } = await import('@/modules/servers/servers.routes');
const { startReadinessCoordinator, stopReadinessCoordinator } = await import('@/modules/servers/servers.readiness');
const { gamesRouter } = await import('@/modules/games/games.routes');
const { errorHandler } = await import('@/middleware/error');
const { initWebSocketServer } = await import('@/ws');
const { initAgentWebSocketServer } = await import('@/ws/agent');
const { installWebSocketUpgradeDispatcher } = await import('@/ws/upgrade');
app.use('/api/v1/servers', serversRouter);
app.use('/api/v1/games', gamesRouter);
app.use(errorHandler);
const userWss = initWebSocketServer();
const agentWss = initAgentWebSocketServer();
installWebSocketUpgradeDispatcher(http, userWss, agentWss);

const token = crypto.randomUUID();
const [host] = await db.insert(agents).values({ name: 'Readiness host', os: 'linux',
  ip: '127.0.0.1', token: hashToken(token) }).returning();
const [user] = await db.insert(users).values({ email: 'readiness@example.test', role: 'admin' }).returning();
assert(host && user);
const session = await createSession(user.id);
const gameId = crypto.randomUUID();
await db.insert(games).values({ id: gameId, name: 'Readiness game', status: 'Published',
  type: 'archive', gamedigType: scenario === 'process' ? null : 'minecraft', queryPort: 27015,
  archive: '/uploads/games/archives/readiness.zip' });
const [created] = await db.insert(servers).values({ name: 'Readiness instance', gameId,
  agentId: host.id, status: 'stopped', isInstalled: true, serverPort: 27015,
  archive: '/uploads/games/archives/readiness.zip', archiveChecksum: 'a'.repeat(64) }).returning();
assert(created);
const id = created.id;
const commands: Array<{ commandId: string; operation: string; serverId: number; input: Record<string, unknown> }> = [];
const events: Array<{ type: string; payload: { server?: { id: number }; id?: number } }> = [];
const errors: unknown[] = [];
const agent = new WebSocket(origin.replace('http:', 'ws:') + '/ws/agent', {
  headers: { Authorization: `Bearer ${token}` },
});
agent.on('error', error => errors.push(error));
agent.on('message', raw => {
  const message = JSON.parse(String(raw));
  if (message.type !== 'agent:command') return;
  commands.push(message.payload);
  // This scenario delivers a real negative acknowledgment only after the
  // independently authenticated final process report has already committed.
  if (scenario === 'latestoprejection' && message.payload.operation === 'stop') return;
  agent.send(JSON.stringify({ type: 'agent:command:ack', payload: {
    version: 1, commandId: message.payload.commandId, agentId: host.id, accepted: true,
  } }));
});
const client = new WebSocket(origin.replace('http:', 'ws:') + '/ws', {
  headers: { Cookie: `session=${session.token}` },
});
client.on('error', error => errors.push(error));
client.on('message', raw => events.push(JSON.parse(String(raw))));

async function eventually(predicate: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 6_000;
  while (!await predicate()) {
    assert.deepEqual(errors, [], 'WebSocket transport must remain healthy');
    assert(Date.now() < deadline, `Timed out waiting for ${label}`);
    await Bun.sleep(10);
  }
}
async function row() {
  const [value] = await db.select().from(servers).where(eq(servers.id, id));
  assert(value);
  return value;
}
async function barrier() {
  await new Promise<void>(resolve => { client.once('pong', () => resolve()); client.ping(); });
}
async function agentBarrier() {
  await new Promise<void>(resolve => { agent.once('pong', () => resolve()); agent.ping(); });
}
function readyEvents() { return events.filter(event => event.type === 'server:ready' && event.payload.server?.id === id); }
async function notReady() {
  assert.notEqual((await row()).status, 'running', 'a live process alone is not ready');
  await barrier();
  assert.equal(readyEvents().length, 0, 'no connection readiness before a successful query');
}
async function request(route: string, method: string, body?: unknown, bearer = false) {
  return fetch(`${origin}/api/v1/${route}`, { method,
    headers: { 'Content-Type': 'application/json', ...(bearer
      ? { Authorization: `Bearer ${token}` } : { Cookie: `session=${session.token}` }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function report(status: string, heartbeat = false) {
  const response = await request(`servers/${id}/${heartbeat ? 'heartbeat' : 'run-status'}`,
    heartbeat ? 'POST' : 'PATCH', { status, ...(heartbeat ? {} : { pid: 4242 }) }, true);
  assert.equal(response.status, heartbeat ? 201 : 200, await response.text());
}
async function start() {
  const response = await request(`servers/${id}/start`, 'POST');
  assert.equal(response.status, 202, await response.text());
  await eventually(() => commands.some(command => command.operation === 'start'), 'authenticated start command');
}
function deferredQuery() {
  let resolve!: (value: typeof answer) => void;
  const pending = new Promise<typeof answer>(done => { resolve = done; });
  query = () => pending;
  return () => resolve(answer);
}

try {
  await eventually(() => agent.readyState === WebSocket.OPEN && events.some(event => event.type === 'connection:ready'), 'authenticated sockets');
  agent.send(JSON.stringify({ type: 'agent:hello', payload: { capabilities: ['lifecycle:v1'] } }));
  await new Promise<void>(resolve => { agent.once('pong', () => resolve()); agent.ping(); });

  if (scenario === 'steammanual' || scenario === 'steamautomatic') {
    await db.update(games).set({ archive: null }).where(eq(games.id, gameId));
    await db.update(servers).set({ steamAppId: '232330',
      archive: scenario === 'steammanual' ? '/uploads/servers/archives/missing.zip' : null, archiveChecksum: null,
      isInstalled: false, installStatus: 'idle', install: 'await log("configure");',
      installBlockly: { blocks: { blocks: [] } } }).where(eq(servers.id, id));
    if (scenario === 'steamautomatic') {
      await db.insert(agents).values({ name: 'Other host', os: 'linux', ip: '127.0.0.2', status: 'online' });
      const otherGameId = crypto.randomUUID();
      await db.insert(games).values({ id: otherGameId, name: 'Other game', type: 'archive' });
      await db.insert(servers).values({ name: 'Other instance', gameId: otherGameId, agentId: host.id, status: 'running' });
    }
    const response = await request(scenario === 'steammanual' ? `servers/${id}/install` : `games/${gameId}/get-or-start`, 'POST');
    assert.equal(response.status, 202, await response.text());
    await eventually(() => commands.some(command => command.operation === 'install'), 'SteamCMD install command');
    const command = commands.find(command => command.operation === 'install')!;
    assert.equal(command.serverId, id);
    assert.equal(command.input.steam_app_id, '232330');
    assert.equal(command.input.archive, null);
    assert.equal(command.input.archive_checksum, null);
    assert.equal(command.input.install_script, 'await log("configure");');
    assert.equal((await row()).installStatus, 'installing');
  } else if (scenario === 'concurrentstart') {
    const responses = await Promise.all(Array.from({ length: 4 }, () => request(`servers/${id}/start`, 'POST')));
    for (const response of responses) assert.equal(response.status, 202, await response.text());
    await eventually(() => commands.some(command => command.operation === 'start'), 'claimed start command');
    await agentBarrier();
    assert.equal(commands.filter(command => command.operation === 'start').length, 1, 'one start per runtime generation');
    assert.equal((await row()).status, 'starting');
  } else if (scenario === 'concurrentnewinstall' || scenario === 'concurrentexistinginstall') {
    if (scenario === 'concurrentnewinstall') {
      await db.delete(servers).where(eq(servers.id, id));
    } else {
      await db.update(servers).set({ isInstalled: false, installStatus: 'idle', status: 'stopped' }).where(eq(servers.id, id));
      for (const operation of ['start', 'stop']) {
        const response = await request(`servers/${id}/${operation}`, 'POST');
        assert.equal(response.status, 400, await response.text());
      }
    }
    const responses = await Promise.all(Array.from({ length: 4 }, () => request(`games/${gameId}/get-or-start`, 'POST')));
    const targets: number[] = [];
    for (const response of responses) {
      assert.equal(response.status, 202);
      const body = await response.json() as { serverId: number };
      targets.push(body.serverId);
    }
    await eventually(() => commands.some(command => command.operation === 'install'), 'claimed install command');
    await agentBarrier();
    const rows = await db.select().from(servers).where(eq(servers.gameId, gameId));
    assert.equal(rows.length, 1, 'insertion races must resolve to one game/agent server');
    assert.equal(new Set(targets).size, 1, 'every caller waits for the same install');
    assert.equal(targets[0], rows[0]!.id);
    assert.equal(commands.filter(command => command.operation === 'install').length, 1, 'only the install claimant dispatches');
    assert.equal(Object.hasOwn(commands.find(command => command.operation === 'install')!.input, 'steam_app_id'), false);
    assert.equal(commands.filter(command => command.operation === 'start').length, 0);
    assert.equal(rows[0]!.installStatus, 'installing');
    for (const operation of ['start', 'stop']) {
      const response = await request(`servers/${rows[0]!.id}/${operation}`, 'POST');
      assert.equal(response.status, 400, await response.text());
    }
    await agentBarrier();
    assert.deepEqual(commands.map(command => command.operation), ['install']);
  } else if (scenario === 'latestoprejection') {
    await start();
    await report('running');
    startReadinessCoordinator();
    await eventually(() => commands.some(command => command.operation === 'stop'), 'timeout stop awaiting acknowledgment');
    assert.equal((await row()).status, 'stopping');
    await report('stopped');
    assert.equal((await row()).status, 'stopped');
    const stop = commands.find(command => command.operation === 'stop')!;
    agent.send(JSON.stringify({ type: 'agent:command:ack', payload: {
      version: 1, commandId: stop.commandId, agentId: host.id,
      accepted: false, code: 'ALREADY_STOPPED', message: 'Process already exited',
    } }));
    await agentBarrier();
    await barrier();
    assert.equal((await row()).status, 'stopped', 'late dispatch failure cannot restore optimistic stopping');
    assert.equal((await row()).pid, null);
    await notReady();
  } else if (scenario === 'restartdeadline') {
    const { serverReadiness } = await import('@/db/schema/server-readiness');
    const marker = () => db.select().from(serverReadiness).where(eq(serverReadiness.serverId, id)).get();
    await start();
    await report('running');
    await eventually(() => calls > 0, 'failed startup query');
    const original = marker();
    assert(original, 'startup budget must be stored durably');
    stopReadinessCoordinator();
    for (let retry = 0; retry < 3; retry++) {
      await report('running', true);
      assert.deepEqual(marker(), original, 'heartbeat must preserve the attempt identity and deadline');
    }
    await Bun.sleep(250);
    await report('running', true);
    assert.deepEqual(marker(), original, 'a later heartbeat cannot renew the durable startup budget');
    // Recreate in-memory state only after updatedAt has changed. Recovery must
    // read the durable budget, not derive a new one from that mutable timestamp.
    stopReadinessCoordinator();
    startReadinessCoordinator();
    assert.deepEqual(marker(), original, 'coordinator recovery must retain the stored budget');
    await eventually(() => commands.some(command => command.operation === 'stop'), 'original deadline requesting managed stop after restart');
    assert(Date.now() <= original.deadlineMs + 900, 'recovery must stop within one coordinator scan of the original deadline');
    assert.equal((await row()).status, 'stopping');
    assert.equal((await row()).pid, 4242);
    await notReady();
  } else if (scenario === 'rejecting') {
    await start();
    await report('running');
    await eventually(() => calls > 0, 'real GameDig adapter invocation');
    await notReady();
    await report('running', true);
    await notReady();
    const response = await request(`games/${gameId}/get-or-start`, 'POST');
    assert.equal(response.status, 202, await response.text());
    await notReady();
  } else if (scenario === 'delayed' || scenario === 'stopped' || scenario === 'reassigned') {
    const resolve = deferredQuery();
    await start();
    const pendingReport = report('running');
    await eventually(() => calls > 0, 'in-flight readiness probe');
    await notReady();
    if (scenario === 'stopped') {
      const response = await request(`servers/${id}/stop`, 'POST');
      assert.equal(response.status, 202, await response.text());
      await report('stopped');
    } else if (scenario === 'reassigned') {
      const body = { agentId: null, recoverFromAgentId: host.id };
      await db.update(agents).set({ status: 'offline' }).where(eq(agents.id, host.id));
      const connected = await request(`servers/${id}`, 'PATCH', body);
      assert.equal(connected.status, 409, 'a stale offline flag cannot override a connected agent');
      await db.update(agents).set({ status: 'online' }).where(eq(agents.id, host.id));
      agent.close();
      await eventually(async () => db.select().from(agents).where(eq(agents.id, host.id)).get()?.status === 'offline',
        'lost agent marked offline after disconnect');
      const response = await request(`servers/${id}`, 'PATCH', body);
      assert.equal(response.status, 200, await response.text());
    }
    resolve();
    await pendingReport;
    if (scenario === 'delayed') {
      await eventually(async () => (await row()).status === 'running', 'query-verified running state');
      await eventually(() => readyEvents().length > 0, 'query-verified ready event');
      const completedQueries = calls;
      const completedReadyEvents = readyEvents().length;
      const pending = await request(`games/${gameId}/get-or-start`, 'POST');
      assert.equal(pending.status, 503, 'an unscheduled backoff must request retry, not promise a future ready event');
      assert.equal(pending.headers.get('retry-after'), '1');
      const pendingBody = await pending.json() as { connect?: string };
      assert.equal(pendingBody.connect, undefined, 'the previous positive query cannot certify a fresh connection request');
      assert.equal(calls, completedQueries, 'immediate polling must not amplify physical queries');
      await barrier();
      assert.equal(readyEvents().length, completedReadyEvents, 'deferred 503 must not announce fresh readiness');
      // Let the one-second network backoff expire without repeatedly polling
      // get-or-start or creating an unscheduled pending readiness generation.
      await Bun.sleep(1100);
      const response = await request(`games/${gameId}/get-or-start`, 'POST');
      assert.equal(response.status, 200);
      assert.equal(calls, completedQueries + 1, 'connection details require a new successful physical query');
      const connection = await response.json() as { connect: string; serverId: number };
      assert.equal(connection.connect, '127.0.0.1:27015', 'remote GameDig connect cannot override the stored endpoint');
      assert.equal(connection.serverId, id);
    } else {
      // Drain completion continuations, then use an ordered socket barrier.
      await Bun.sleep(50);
      await notReady();
      assert.equal((await row()).status, 'stopped');
      if (scenario === 'reassigned') assert.equal((await row()).agentId, null);
    }
  } else if (scenario === 'timeout') {
    await start();
    await report('running');
    startReadinessCoordinator();
    await eventually(() => commands.some(command => command.operation === 'stop'), 'managed stop after readiness deadline');
    assert.equal((await row()).status, 'stopping', 'acknowledged stop is not proof the process exited');
    assert.equal((await row()).pid, 4242, 'retain process identity until stop completion');
    await report('running', true);
    assert.equal((await row()).status, 'stopping', 'late heartbeat cannot cancel managed stop');
    await notReady();
    await report('stopped');
    assert.equal((await row()).status, 'stopped');
    assert.equal((await row()).pid, null);
  } else if (scenario === 'process') {
    await start();
    await report('running');
    assert.equal((await row()).status, 'running');
    assert.equal(calls, 0, 'no protocol query for process-only servers');
    await eventually(() => readyEvents().length > 0, 'process-only ready event');
  } else if (scenario === 'cached') {
    query = async () => answer;
    const status = await request(`servers/${id}/status`, 'GET');
    assert.equal(status.status, 200, await status.text());
    assert.equal(calls, 1);
    await db.update(servers).set({ status: 'running', pid: 4242 }).where(eq(servers.id, id));
    query = async () => { throw new Error('Server no longer responds'); };
    const response = await request(`games/${gameId}/get-or-start`, 'POST');
    const body = await response.json() as { connect?: string };
    assert.notEqual(response.status, 200, 'cached status cannot authorize connection');
    assert.equal(body.connect, undefined);
    assert(calls > 1, 'legacy running rows require a new network query');
    await barrier();
    assert.equal(readyEvents().length, 0);
  } else if (scenario === 'stopping') {
    await db.update(servers).set({ status: 'stopping', isInstalled: false, pid: 4242 }).where(eq(servers.id, id));
    await request(`games/${gameId}/get-or-start`, 'POST');
    await barrier();
    assert.equal((await row()).status, 'stopping');
    assert.notEqual((await row()).installStatus, 'installing', 'no install fallback over a stopping process');
    assert.equal(commands.filter(command => command.serverId === id).length, 0);
    assert.equal(readyEvents().length, 0);
  } else throw new Error(`Unknown readiness scenario ${scenario}`);
  assert.deepEqual(errors, []);
} finally {
  stopReadinessCoordinator();
  agent.terminate();
  client.terminate();
  for (const socket of agentWss.clients) socket.terminate();
  for (const socket of userWss.clients) socket.terminate();
  await Promise.all([new Promise<void>(resolve => agentWss.close(() => resolve())),
    new Promise<void>(resolve => userWss.close(() => resolve()))]);
  http.closeAllConnections();
  await new Promise<void>(resolve => http.close(() => resolve()));
}
