import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { Request, Response } from 'express';

const events: Array<{ type: string; payload: any }> = [];
const commands: Array<{ operation: string; payload: any }> = [];
let calls = 0;
let active = 0;
let peak = 0;
let fail = false;
let release: (() => void) | undefined;
const releases: Array<() => void> = [];
let block = false;
let stopDeliveryRelease: (() => void) | undefined;
let blockStopDelivery = false;
let blockStartDelivery = false;
let startDeliveryRelease: (() => void) | undefined;
mock.module('@/ws', () => ({ broadcast: (event: any) => { events.push(event); } }));
mock.module('@/ws/agent-commands', () => ({
  registerCommandSocket() {}, unregisterCommandSocket() {}, setCommandCapabilities() {}, handleCommandAck() {},
  handleJoinLinkResult() {}, requestAgentJoinLink: async () => null,
  deliverAgentCommand: async (
  _agent: number, _server: number, operation: string, payload: any,
) => {
  commands.push({ operation, payload });
  if (operation === 'start') {
    const blocked = blockStartDelivery;
    if (blocked) await new Promise<void>((resolve) => { startDeliveryRelease = resolve; });
    return { status: blocked ? 'unavailable' : 'accepted' };
  }
  if (operation === 'stop' && blockStopDelivery) await new Promise<void>((resolve) => { stopDeliveryRelease = resolve; });
  return { status: 'unavailable' }; // Explicit delivery failure must remain stopping.
} }));
mock.module('gamedig', () => ({ games: { openttd: {} }, GameDig: { query: async (options: any) => {
  calls++; active++; peak = Math.max(peak, active);
  assert.equal(options.host, '127.0.0.1');
  assert.equal(options.givenPortOnly, true);
  if (options.maxRetries !== undefined) assert.equal(options.maxRetries, 1);
  if (options.attemptTimeout !== undefined) assert(options.attemptTimeout <= 2500);
  try {
    if (block) await new Promise<void>((resolve) => { release = resolve; releases.push(resolve); });
    else await Bun.sleep(10);
    if (fail) throw new Error('No UDP listener');
    return { name: 'Test', queryPort: options.port, connect: 'attacker.invalid:1', players: [], bots: [] };
  } finally { active--; }
} } }));

const { db } = await import('@/db/client');
const { agents, games, servers, serverReadiness } = await import('@/db/schema');
const { beginReadiness, checkReadiness, ensureReadinessDeadline, forgetReadiness, stopReadinessCoordinator } = await import('@/modules/servers/servers.readiness');
const { updateRunStatus, heartbeat, getOrStart, startServer } = await import('@/modules/servers/servers.lifecycle');
const { queryGameServer } = await import('@/modules/query/gamedig.service');
const agent = db.insert(agents).values({ name: 'readiness host', os: 'linux', ip: '127.0.0.1', status: 'online' }).returning().get()!;
const game = db.insert(games).values({ id: crypto.randomUUID(), name: 'Readiness', type: 'Game', status: 'Published', gamedigType: 'openttd', queryPort: 3979 }).returning().get()!;
const server = db.insert(servers).values({ name: 'Readiness server', gameId: game.id, agentId: agent.id,
  status: 'starting', isInstalled: true, pid: 321, serverPort: 3979 }).returning().get()!;
const row = () => db.select().from(servers).where(eq(servers.id, server.id)).get()!;
const context = () => ({ server: row(), game, agent });
ensureReadinessDeadline(server, game);
const report = (body: any) => ({ params: { id: String(server.id) }, body, agent: { id: agent.id } }) as Request;
const readyCount = () => events.filter((e) => e.type === 'server:ready').length;

if (process.env.GAMEDIG_SSRF_DENY_PRIVATE === 'true') {
  beginReadiness(context());
  assert.equal(await checkReadiness(server.id), false);
  assert.equal(calls, 0, 'policy must reject before GameDig');
  await Bun.sleep(420);
  await checkReadiness(server.id);
  assert.equal(row().status, 'stopping');
  assert.equal(row().pid, 321);
  assert.equal(commands[0]?.operation, 'stop');
  assert.equal(readyCount(), 0);
} else {
  // Warm diagnostics cache cannot certify startup; the internal call is fresh.
  await queryGameServer({ type: 'openttd', host: agent.ip!, port: 3979 });
  assert.equal(calls, 1);
  fail = true;
  beginReadiness(context());
  await Promise.all([checkReadiness(server.id), checkReadiness(server.id), checkReadiness(server.id)]);
  assert.equal(calls, 2, 'startup probes are fresh and single-flight');
  assert.equal(row().status, 'starting');
  assert.equal(readyCount(), 0);
  await updateRunStatus(report({ status: 'running', pid: 321 }));
  await heartbeat(report({ status: 'running', currentPlayers: 1 }));
  assert.equal(row().status, 'starting', 'reports cannot bypass readiness');
  await Bun.sleep(420);
  await checkReadiness(server.id);
  assert.equal(row().status, 'stopping');
  assert.equal(row().pid, 321);
  assert.equal(commands[0]?.payload.pid, 321);
  assert.equal(commands[0]?.operation, 'stop');
  await heartbeat(report({ status: 'running' }));
  assert.equal(row().status, 'stopping', 'late report cannot undo managed stop');
  let responseStatus = 0;
  const responseHeaders = new Map<string, string>();
  const response = { status: (n: number) => { responseStatus = n; },
    setHeader: (name: string, value: string) => { responseHeaders.set(name, value); } } as unknown as Response;
  await getOrStart({ params: { id: game.id }, user: { role: 'admin' } } as Request, response);
  assert.equal(responseStatus, 202);
  assert.equal(commands.length, 1, 'stopping must not trigger another launch');
  await updateRunStatus(report({ status: 'stopped' }));
  assert.equal(row().pid, null);
  assert.equal(beginReadiness({ server, game, agent }), false, 'stale callbacks cannot recreate an attempt after confirmed stop');
  assert.equal(db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get(), undefined);

  // Successful endpoint verification promotes once and uses stored connection data.
  fail = false;
  db.update(servers).set({ status: 'starting', pid: 322 }).where(eq(servers.id, server.id)).run();
  await Bun.sleep(1000); // Physical query completion backoff survives new launches.
  ensureReadinessDeadline(row(), game);
  assert.equal(await checkReadiness(server.id), true);
  assert.equal(row().status, 'running');
  assert.equal(beginReadiness({ server, game, agent }), true, 'stale starting snapshot uses canonical running generation');
  assert.equal(db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get(), undefined,
    'stale starting snapshot cannot poison a successfully promoted endpoint');
  assert.equal(readyCount(), 1);
  assert.equal(events.find((e) => e.type === 'server:ready')?.payload.ipAddress, agent.ip);
  await updateRunStatus(report({ status: 'running', pid: 322 }));
  assert.equal(readyCount(), 1, 'duplicate process reports do not emit ready');
  const before = calls;
  for (let i = 0; i < 5; i++) assert.equal(await checkReadiness(server.id, true), false);
  assert.equal(calls, before, 'successful probes retain a physical one-second backoff');
  await assert.rejects(() => getOrStart({ params: { id: game.id }, user: { role: 'admin' } } as Request, response),
    { statusCode: 503 }, 'backoff must request an explicit retry, not promise an unscheduled ready event');
  assert.equal(responseHeaders.get('Retry-After'), '1');
  await Bun.sleep(1010);
  const connection = await getOrStart({ params: { id: game.id }, user: { role: 'admin' } } as Request, response) as any;
  assert.equal(responseStatus, 200);
  assert.equal(calls, before + 1, 'get-or-start requires a new probe even with a positive cache');
  assert.equal(connection.connect, '127.0.0.1:3979');

  // Stop/reassignment/PID/config mutation while a query is in flight invalidates promotion.
  for (const mutation of [{ status: 'stopping' }, { pid: 999 }, { queryPort: 3980 }, { agentId: null }]) {
    await Bun.sleep(1010);
    db.delete(serverReadiness).where(eq(serverReadiness.serverId, server.id)).run();
    forgetReadiness(server.id);
    db.update(servers).set({ status: 'starting', pid: 322, agentId: agent.id, queryPort: 3979 }).where(eq(servers.id, server.id)).run();
    ensureReadinessDeadline(row(), game);
    block = true;
    const check = checkReadiness(server.id);
    while (!release) await Bun.sleep(1);
    db.update(servers).set(mutation).where(eq(servers.id, server.id)).run();
    const finish = release; release = undefined; finish();
    assert.equal(await check, false);
    assert.notEqual(row().status, 'running');
    block = false;
  }
  // A new target generation cannot bypass physical backoff either.
  const beforeGeneration = calls;
  forgetReadiness(server.id);
  db.update(servers).set({ status: 'starting', agentId: agent.id, pid: 888 }).where(eq(servers.id, server.id)).run();
  assert.equal(await checkReadiness(server.id), false);
  assert.equal(calls, beforeGeneration);

  // Restart, heartbeats and PID/config changes preserve the durable epoch budget.
  stopReadinessCoordinator();
  const durable = db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get()!;
  db.update(servers).set({ pid: 889, queryPort: 4000, updatedAt: new Date() }).where(eq(servers.id, server.id)).run();
  beginReadiness(context(), true);
  assert.equal(db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get()!.deadlineMs, durable.deadlineMs);
  stopReadinessCoordinator();
  assert.equal(db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get()!.attemptId, durable.attemptId);

  // A late rejected STOP acknowledgement must not resurrect stopping after the
  // authenticated agent has already confirmed termination.
  db.update(serverReadiness).set({ deadlineMs: Date.now() - 1 }).where(eq(serverReadiness.serverId, server.id)).run();
  blockStopDelivery = true;
  beginReadiness(context(), true);
  const timeout = checkReadiness(server.id);
  while (!stopDeliveryRelease) await Bun.sleep(1);
  assert.equal(row().status, 'stopping');
  await updateRunStatus(report({ status: 'stopped' }));
  stopDeliveryRelease();
  await timeout;
  assert.equal(row().status, 'stopped');
  assert.equal(db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get(), undefined);
  blockStopDelivery = false;

  // An old failed START delivery cannot reset a newer launch after confirmed
  // termination, even when both pending generations have a null PID.
  blockStartDelivery = true;
  const oldStart = assert.rejects(startServer(report({}), response), { statusCode: 503 });
  while (!startDeliveryRelease) await Bun.sleep(1);
  const oldStartId = db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get()!.attemptId;
  await updateRunStatus(report({ status: 'stopped' }));
  blockStartDelivery = false;
  await startServer(report({}), response);
  const newStartId = db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get()!.attemptId;
  assert.notEqual(oldStartId, newStartId);
  startDeliveryRelease();
  await oldStart;
  assert.equal(row().status, 'starting');
  assert.equal(db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get()!.attemptId, newStartId);
  await updateRunStatus(report({ status: 'stopped' }));

  // More than 64 verified servers cannot bypass pending admission on client
  // revalidation, including by changing a previously verified target generation.
  const verifiedServers = [];
  for (let i = 0; i < 70; i++) {
    const otherGame = db.insert(games).values({ id: crypto.randomUUID(), name: `capacity-${i}`, type: 'Game',
      gamedigType: 'openttd', queryPort: 3979 }).returning().get()!;
    const otherServer = db.insert(servers).values({ name: `capacity-${i}`, gameId: otherGame.id, agentId: agent.id,
      status: 'starting', pid: 1000 + i, serverPort: 3979 }).returning().get()!;
    ensureReadinessDeadline(otherServer, otherGame);
    assert.equal(await checkReadiness(otherServer.id), true);
    verifiedServers.push(otherServer);
  }
  await Bun.sleep(1010);
  releases.length = 0;
  release = undefined;
  block = true;
  const pending = verifiedServers.map((s) => checkReadiness(s.id, true));
  while (releases.length < 4) await Bun.sleep(1);
  await Bun.sleep(10);
  assert.equal(db.select().from(serverReadiness).all().length, 64);
  const healthy = verifiedServers[69]!;
  const commandsBeforeOverload = commands.length;
  db.update(servers).set({ queryPort: 3980 }).where(eq(servers.id, healthy.id)).run();
  assert.equal(await checkReadiness(healthy.id, true), false);
  assert.equal(db.select().from(serverReadiness).all().length, 64);
  assert.equal(db.select().from(servers).where(eq(servers.id, healthy.id)).get()!.status, 'running');
  assert.equal(commands.length, commandsBeforeOverload, 'user-driven overload cannot stop a healthy server');
  for (const finish of releases) finish();
  await Promise.all(pending);
  block = false;
  assert(peak <= 4);
}
stopReadinessCoordinator();
console.log('readiness fixture passed');
process.exit(0);
