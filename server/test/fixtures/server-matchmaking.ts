import assert from 'node:assert/strict';
import { mock, spyOn } from 'bun:test';
import express from 'express';
import { eq } from 'drizzle-orm';
import { GameDig, type GameDigQueryOptions, type GameDigState } from 'gamedig';

assert.equal(process.env.DATABASE_PATH, ':memory:');
const effects: unknown[] = [];
mock.module('@/ws', () => ({ broadcast: (...args: unknown[]) => effects.push(args) }));
mock.module('@/modules/servers/servers.lifecycle', () => ({ getOrStart: () => { effects.push('lifecycle'); throw new Error('Unexpected lifecycle action'); } }));
let joinLink: string | null = null;
const joinRequests: [number, number, string][] = [];
mock.module('@/ws/agent-commands', () => ({
  deliverAgentCommand: () => { effects.push('command'); throw new Error('Unexpected command'); },
  requestAgentJoinLink: async (agentId: number, serverId: number, script: string) => {
    joinRequests.push([agentId, serverId, script]);
    return joinLink;
  },
}));

const { db } = await import('@/db/client');
const { agents, games, servers, users, serverReadiness } = await import('@/db/schema');
const { createSession } = await import('@/auth/session');
const { gamesRouter } = await import('@/modules/games/games.routes');
const { errorHandler } = await import('@/middleware/error');
const { queryGameServer } = await import('@/modules/query/gamedig.service');
const { verifyGameServerConnection } = await import('@/modules/servers/servers.matchmaking.service');

const game = db.insert(games).values({ id: crypto.randomUUID(), name: 'Matchmaking', type: 'Game', status: 'Published',
  gamedigType: 'minecraft', queryPort: 25565 }).returning().get()!;
const draft = db.insert(games).values({ id: crypto.randomUUID(), name: 'Draft', type: 'Game', status: 'Draft' }).returning().get()!;
const agent = db.insert(agents).values({ name: 'Host', os: 'linux', ip: '8.8.8.8', status: 'online', token: 'secret-token' }).returning().get()!;
const server = db.insert(servers).values({ gameId: game.id, agentId: agent.id, name: 'Alpha%_', status: 'running',
  pid: 123, serverPort: 25566, currentPlayers: 1, maxPlayers: 10, play: 'secret-script',
  serverConfig: { password: 'secret-config' } }).returning().get()!;
for (const status of ['stopped', 'starting', 'stopping']) {
  db.insert(servers).values({ gameId: game.id, name: status, status, serverPort: 25566 }).run();
}
const foreign = db.insert(servers).values({ gameId: draft.id, name: 'Hidden', status: 'running' }).returning().get()!;
const webUser = db.insert(users).values({ email: 'admin@example.test', role: 'admin' }).returning().get()!;
const desktopUser = db.insert(users).values({ role: 'user' }).returning().get()!;
const ordinaryUser = db.insert(users).values({ email: 'user@example.test', role: 'user' }).returning().get()!;
const web = await createSession(webUser.id);
const desktop = await createSession(desktopUser.id, 'desktop-basic');
const nativeAdmin = await createSession(webUser.id, 'desktop-discord');
const ordinary = await createSession(ordinaryUser.id);
const cookie = { Cookie: `session=${web.token}` };
const bearer = { Authorization: `Bearer ${desktop.token}` };
const viewer = { user: { ...webUser, role: 'admin' as const, avatarOptions: null }, sessionKind: 'web' as const };

let active = 0;
let peak = 0;
let failure = false;
let invalidCounts = false;
let block = false;
const releases: Array<() => void> = [];
const waiters: Array<() => void> = [];
const optionsSeen: GameDigQueryOptions[] = [];
const querySpy = spyOn(GameDig, 'query').mockImplementation(async (options) => {
  optionsSeen.push(options);
  active++;
  peak = Math.max(peak, active);
  try {
    if (block) await new Promise<void>((resolve) => {
      releases.push(resolve);
      waiters.shift()?.();
    });
    if (failure) throw new Error('secret upstream hostname and credential');
    return { name: 'Query', numplayers: invalidCounts ? -1 : 3, maxplayers: 16, players: [], bots: [],
      queryPort: 1, connect: 'attacker.invalid:1', raw: {} } as GameDigState;
  } finally { active--; }
});
const waitForProbe = () => new Promise<void>((resolve) => waiters.push(resolve));
const releaseAll = () => { for (const release of releases.splice(0)) release(); };
const app = express();
app.use('/api/v1/games', gamesRouter);
app.use(errorHandler);
const listener = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => listener.once('listening', resolve));
const address = listener.address();
assert(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}/api/v1/games`;
const listPath = `/${game.id}/servers`;
const connectionPath = `${listPath}/${server.id}/connection`;
async function request(suffix: string, status = 200, headers: Record<string, string> = cookie) {
  const response = await fetch(base + suffix, { headers });
  const body = await response.json() as any;
  assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return { response, body };
}
const stored = () => db.select().from(servers).where(eq(servers.id, server.id)).get()!;
const baseline = db.select().from(servers).all();
try {
  await request(listPath, 401, {});
  await request(connectionPath, 401, {});
  await request(`/${draft.id}/servers`, 404, bearer);
  await request(`/${draft.id}/servers`, 404, { Authorization: `Bearer ${nativeAdmin.token}` });
  await request(`/${draft.id}/servers/${foreign.id}/connection`, 404, { Authorization: `Bearer ${nativeAdmin.token}` });
  await request(`/${draft.id}/servers`, 404, { Cookie: `session=${ordinary.token}` });
  assert.equal((await request(`/${draft.id}/servers`)).body.items.length, 1);
  const listed = (await request(listPath, 200, bearer)).body;
  assert.equal(listed.meta.total, 4);
  assert.deepEqual(listed.items.map((item: any) => item.status), ['running', 'stopped', 'starting', 'stopping']);
  assert.equal(listed.items[0].canAttemptJoin, true);
  assert.deepEqual(Object.keys(listed.items[0]).sort(), ['serverId', 'gameId', 'name', 'status', 'installStatus',
    'agentStatus', 'ipAddress', 'serverPort', 'currentPlayers', 'maxPlayers', 'canAttemptJoin'].sort());
  for (const item of listed.items.slice(1)) {
    assert.equal(item.canAttemptJoin, false);
    assert.equal(item.ipAddress, null);
    assert.equal(item.serverPort, null);
  }
  assert.equal(querySpy.mock.calls.length, 0);
  assert.deepEqual((await request(`${listPath}?page=2&perPage=2`)).body.meta,
    { page: 2, perPage: 2, total: 4, totalPages: 2 });
  assert.equal((await request(`${listPath}?status=running&search=%25_`)).body.items.length, 1);
  await request(`${listPath}?gameId=${draft.id}`, 400);
  await request(`${listPath}?status=invalid`, 400);
  await request(`${listPath}?perPage=101`, 400);
  await request('/invalid/servers', 400);
  await request(`/${crypto.randomUUID()}/servers`, 404);
  await request(`${listPath}/${foreign.id}/connection`, 404);
  await request(`${listPath}/99999/connection`, 404);
  await request(`${listPath}/1junk/connection`, 400);
  await request(`${listPath}/9007199254740992/connection`, 400);
  await request(`${connectionPath}?host=1.1.1.1`, 400);
  await request(`${connectionPath}?port=1234`, 400);
  await request(`/${draft.id}/servers/${foreign.id}/connection`, 404, bearer);
  await queryGameServer({ type: 'minecraft', host: agent.ip, port: 25565 });
  const beforeFresh = optionsSeen.length;
  const result = (await request(connectionPath, 200, bearer)).body;
  assert.equal(optionsSeen.length, beforeFresh + 1);
  assert.deepEqual(result, { gameId: game.id, serverId: server.id, ipAddress: agent.ip, serverPort: 25566,
    connect: '8.8.8.8:25566', currentPlayers: 3, maxPlayers: 16, queriedAt: result.queriedAt, verified: true });
  assert(Number.isFinite(Date.parse(result.queriedAt)));
  assert.deepEqual(optionsSeen.at(-1), { type: 'minecraft', host: agent.ip, port: 25565,
    givenPortOnly: true, portCache: false, socketTimeout: 1000, attemptTimeout: 2500, maxRetries: 0 });
  assert.deepEqual(db.select().from(servers).all(), baseline);

  const query = 'return serverJoinLinkResult("halo://join/test");';
  db.update(servers).set({ query, gamedigType: '' }).where(eq(servers.id, server.id)).run();
  const joinEntry = (await request(listPath, 200, bearer)).body.items[0];
  assert.equal(joinEntry.requiresJoinLink, true);
  assert.equal(joinEntry.canAttemptJoin, true);
  assert.equal('joinLink' in joinEntry, false);
  assert.equal(joinRequests.length, 0);
  const probesBeforeJoin = optionsSeen.length;
  joinLink = 'halo://join/live-test';
  assert.equal((await request(connectionPath, 200, bearer)).body.joinLink, joinLink);
  assert.deepEqual(joinRequests, [[agent.id, server.id, query]]);
  joinLink = null;
  assert.equal((await request(connectionPath, 502, bearer)).body.message, 'The host agent could not resolve a join link');
  assert.equal(optionsSeen.length, probesBeforeJoin);
  db.update(servers).set(server).where(eq(servers.id, server.id)).run();

  for (const mutation of [{ status: 'stopped' }, { agentId: null }]) {
    db.update(servers).set(mutation).where(eq(servers.id, server.id)).run();
    await request(connectionPath, 409);
    db.update(servers).set(server).where(eq(servers.id, server.id)).run();
  }
  db.update(agents).set({ status: 'offline' }).where(eq(agents.id, agent.id)).run();
  assert.equal((await request(listPath)).body.items[0].canAttemptJoin, false);
  await request(connectionPath, 409);
  db.update(agents).set(agent).where(eq(agents.id, agent.id)).run();
  for (const mutation of [{ gamedigType: '' }, { gamedigType: 'unknown' }, { gamedigType: 'protocol-minecraft' },
    { queryPort: 0 }, { serverPort: null }, { serverPort: 65536 }]) {
    db.update(servers).set(mutation).where(eq(servers.id, server.id)).run();
    assert.equal((await request(listPath)).body.items[0].canAttemptJoin, false);
    await request(connectionPath, 400);
    db.update(servers).set(server).where(eq(servers.id, server.id)).run();
  }
  db.update(games).set({ gamedigType: null }).where(eq(games.id, game.id)).run();
  await request(connectionPath, 400);
  db.update(games).set(game).where(eq(games.id, game.id)).run();
  db.update(games).set({ queryPort: null }).where(eq(games.id, game.id)).run();
  await request(connectionPath, 400);
  db.update(games).set(game).where(eq(games.id, game.id)).run();
  db.update(servers).set({ gamedigType: 'csgo', queryPort: 27015 }).where(eq(servers.id, server.id)).run();
  assert.equal((await request(connectionPath)).body.serverPort, 25566);
  assert.equal(optionsSeen.at(-1)?.type, 'csgo');
  assert.equal(optionsSeen.at(-1)?.port, 27015);
  db.update(servers).set(server).where(eq(servers.id, server.id)).run();
  db.update(agents).set({ ip: 'hostname.invalid' }).where(eq(agents.id, agent.id)).run();
  await request(connectionPath, 400);
  db.update(agents).set({ ip: '127.0.0.1' }).where(eq(agents.id, agent.id)).run();
  const beforePolicy = optionsSeen.length;
  await request(connectionPath, process.env.GAMEDIG_SSRF_DENY_PRIVATE === 'true' ? 400 : 200);
  assert.equal(optionsSeen.length, beforePolicy + (process.env.GAMEDIG_SSRF_DENY_PRIVATE === 'true' ? 0 : 1));
  db.update(agents).set({ ip: '2606:4700:4700::1111' }).where(eq(agents.id, agent.id)).run();
  assert.equal((await request(connectionPath)).body.connect, '[2606:4700:4700::1111]:25566');
  db.update(agents).set(agent).where(eq(agents.id, agent.id)).run();
  failure = true;
  assert.equal((await request(connectionPath, 502)).body.message, 'Server health verification failed');
  failure = false;
  invalidCounts = true;
  await request(connectionPath, 502);
  invalidCounts = false;

  const mutations = [
    () => db.update(servers).set({ pid: 999 }).where(eq(servers.id, server.id)).run(),
    () => db.update(servers).set({ agentId: null }).where(eq(servers.id, server.id)).run(),
    () => db.update(servers).set({ status: 'stopping' }).where(eq(servers.id, server.id)).run(),
    () => db.update(servers).set({ queryPort: 25567 }).where(eq(servers.id, server.id)).run(),
    () => db.update(servers).set({ gamedigType: 'csgo' }).where(eq(servers.id, server.id)).run(),
    () => db.update(servers).set({ serverPort: 25567 }).where(eq(servers.id, server.id)).run(),
    () => db.update(agents).set({ ip: '1.1.1.1' }).where(eq(agents.id, agent.id)).run(),
    () => db.update(agents).set({ status: 'offline' }).where(eq(agents.id, agent.id)).run(),
    () => db.update(games).set({ gamedigType: 'csgo' }).where(eq(games.id, game.id)).run(),
    () => db.update(games).set({ queryPort: 25568 }).where(eq(games.id, game.id)).run(),
  ];
  block = true;
  for (const mutate of mutations) {
    const started = waitForProbe();
    const pending = request(connectionPath, 409);
    await started;
    mutate();
    releaseAll();
    await pending;
    db.update(servers).set(server).where(eq(servers.id, server.id)).run();
    db.update(agents).set(agent).where(eq(agents.id, agent.id)).run();
    db.update(games).set(game).where(eq(games.id, game.id)).run();
  }
  const visibilityStarted = waitForProbe();
  const hiddenPending = request(connectionPath, 404, bearer);
  await visibilityStarted;
  db.update(games).set({ status: 'Draft' }).where(eq(games.id, game.id)).run();
  releaseAll();
  await hiddenPending;
  db.update(games).set(game).where(eq(games.id, game.id)).run();

  for (const remove of [false, true]) {
    const started = waitForProbe();
    const pending = request(connectionPath, 404);
    await started;
    if (remove) db.delete(servers).where(eq(servers.id, server.id)).run();
    else db.update(servers).set({ gameId: draft.id }).where(eq(servers.id, server.id)).run();
    releaseAll();
    await pending;
    if (remove) db.insert(servers).values(server).run();
    else db.update(servers).set(server).where(eq(servers.id, server.id)).run();
  }
  const failedRaceStarted = waitForProbe();
  const failedRace = request(connectionPath, 409);
  await failedRaceStarted;
  failure = true;
  db.update(servers).set({ pid: 456 }).where(eq(servers.id, server.id)).run();
  releaseAll();
  await failedRace;
  failure = false;
  db.update(servers).set(server).where(eq(servers.id, server.id)).run();

  const admissionStarted = waitForProbe();
  const first = request(connectionPath);
  await admissionStarted;
  const same = await request(connectionPath, 503);
  assert.equal(same.response.headers.get('retry-after'), '1');
  const pending: Promise<unknown>[] = [first];
  for (let index = 0; index < 3; index++) {
    const additionalAgent = db.insert(agents).values({ name: `extra ${index}`, os: 'linux', ip: '8.8.4.4', status: 'online' }).returning().get()!;
    const additional = db.insert(servers).values({ gameId: game.id, agentId: additionalAgent.id,
      name: `extra ${index}`, status: 'running', pid: 1000 + index, serverPort: 25566 }).returning().get()!;
    const started = waitForProbe();
    pending.push(verifyGameServerConnection(viewer, game.id, additional.id));
    await started;
  }
  const fifthAgent = db.insert(agents).values({ name: 'fifth', os: 'linux', ip: '8.8.4.4', status: 'online' }).returning().get()!;
  const fifth = db.insert(servers).values({ gameId: game.id, agentId: fifthAgent.id,
    name: 'fifth', status: 'running', pid: 2000, serverPort: 25566 }).returning().get()!;
  const full = await request(`${listPath}/${fifth.id}/connection`, 503);
  assert.equal(full.response.headers.get('retry-after'), '1');
  assert.equal(active, 4);
  assert.equal(peak, 4);
  releaseAll();
  await Promise.all(pending);
  block = false;
  await request(connectionPath);

  const limitedSession = await createSession(desktopUser.id, 'desktop-basic');
  const limited = { Authorization: `Bearer ${limitedSession.token}` };
  for (let index = 0; index < 60; index++) await request(`${listPath}/99999/connection`, 404, limited);
  const rateLimited = await request(connectionPath, 429, limited);
  assert(rateLimited.response.headers.get('retry-after'));
  await request(connectionPath, 200, bearer);
  assert.deepEqual(stored(), server);
  assert.equal(db.select().from(serverReadiness).all().length, 0);
  assert.deepEqual(effects, []);
} finally {
  releaseAll();
  querySpy.mockRestore();
  listener.closeAllConnections();
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
}
