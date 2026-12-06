import assert from 'node:assert/strict';
import express from 'express';
import { WebSocket } from 'ws';
import { eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { games, servers, users } from '@/db/schema';
import { createSession, invalidateSession } from '@/auth/session';
import { broadcast, initWebSocketServer } from '@/ws';
import { gamesRouter } from '@/modules/games/games.routes';
import { ServerResource } from '@/modules/servers/servers.resource';
import { errorHandler } from '@/middleware/error';
import type { WSEvent } from '@/ws/events';

const app = express();
app.use(express.json(), gamesRouter, errorHandler);
const server = app.listen(0, '127.0.0.1');
const wss = initWebSocketServer(server);
await new Promise<void>((resolve) => server.once('listening', resolve));
const address = server.address();
assert(address && typeof address === 'object');
const origin = `http://127.0.0.1:${address.port}`;
const clients: WebSocket[] = [];

function connect(headers: Record<string, string> = {}) {
  const socket = new WebSocket(`${origin.replace('http:', 'ws:')}/ws`, { headers });
  clients.push(socket);
  return socket;
}

function nextEvent(socket: WebSocket): Promise<WSEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket event timed out')), 5000);
    socket.once('message', (message) => {
      clearTimeout(timer);
      resolve(JSON.parse(message.toString()) as WSEvent);
    });
    socket.once('error', (error) => { clearTimeout(timer); reject(error); });
    socket.once('close', () => { clearTimeout(timer); reject(new Error('Socket closed before event')); });
  });
}

function closedCode(socket: WebSocket): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Revoked session remained connected')), 5000);
    socket.once('close', (code) => { clearTimeout(timer); resolve(code); });
  });
}

async function rejected(headers: Record<string, string>) {
  const socket = connect(headers);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Authentication rejection timed out')), 5000);
    socket.on('message', () => reject(new Error('Rejected socket received a broadcast')));
    socket.once('error', reject);
    socket.once('close', (code) => {
      clearTimeout(timer);
      try { assert.equal(code, 4001); resolve(); } catch (error) { reject(error); }
    });
  });
}

try {
  const [admin] = await db.insert(users).values({ email: 'admin@example.test', role: 'admin' }).returning();
  const [player] = await db.insert(users).values({ displayName: 'Player' }).returning();
  assert(admin && player);
  const web = await createSession(admin.id);
  const desktop = await createSession(admin.id, 'desktop-discord');
  const basic = await createSession(player.id, 'desktop-basic');
  await rejected({});
  await rejected({ Authorization: 'Bearer invalid' });
  await rejected({ Authorization: `Bearer ${web.token}` });
  await rejected({ Cookie: `session=${desktop.token}` });
  await rejected({ Authorization: 'invalid', Cookie: `session=${web.token}` });
  if (process.argv[2] === 'discord') {
    await rejected({ Authorization: `Bearer ${basic.token}` });
  } else {
    const basicSocket = connect({ Authorization: `Bearer ${basic.token}` });
    assert.equal((await nextEvent(basicSocket)).type, 'connection:ready');
    // A formerly basic user becoming staff invalidates their basic credential.
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, player.id));
    const closed = closedCode(basicSocket);
    basicSocket.pong();
    assert.equal(await closed, 4001);
    await rejected({ Authorization: `Bearer ${basic.token}` });
  }
  const browser = connect({ Cookie: `session=${web.token}` });
  const browserReady = nextEvent(browser);
  const client = connect({ Authorization: `Bearer ${desktop.token}` });
  const clientReady = nextEvent(client);
  assert.equal((await browserReady).type, 'connection:ready');
  assert.equal((await clientReady).type, 'connection:ready');

  async function mutate(method: string, path: string, body?: unknown) {
    const received = Promise.all([nextEvent(browser), nextEvent(client)]);
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { Authorization: `Bearer ${desktop.token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert(response.ok, await response.text());
    const [browserEvent, desktopEvent] = await received;
    assert.deepEqual(browserEvent, desktopEvent);
    return desktopEvent;
  }
  const created = await mutate('POST', '/', { name: 'Live game', type: 'archive', description: 'Initial', status: 'Published' });
  assert.equal(created.type, 'game:created');
  assert.deepEqual([created.payload.sourceRepoGeneration, created.payload.sourceRevision, created.payload.sourceRevisionDigest], [null, null, null]);
  assert('id' in created.payload);
  const id = created.payload.id;
  await db.update(games).set({ sourceRepoGeneration: 'generation', sourceRevision: 7, sourceRevisionDigest: 'digest' }).where(eq(games.id, id));
  const updated = await mutate('PATCH', `/${id}`, { name: 'Renamed live game', needsKey: true });
  assert.equal(updated.type, 'game:updated');
  assert('name' in updated.payload && updated.payload.name === 'Renamed live game');
  assert.deepEqual([updated.payload.sourceRepoGeneration, updated.payload.sourceRevision, updated.payload.sourceRevisionDigest], ['generation', 7, 'digest']);

  const [viewer] = await db.insert(users).values({ displayName: 'Viewer' }).returning();
  assert(viewer);
  const viewerSession = await createSession(viewer.id);
  const viewerSocket = connect({ Cookie: `session=${viewerSession.token}` });
  assert.equal((await nextEvent(viewerSocket)).type, 'connection:ready');
  const [dedicated] = await db.insert(servers).values({ name: 'Server', gameId: id, sourceRepoGeneration: 'generation', sourceRevision: 7, sourceRevisionDigest: 'digest', play: 'secret', playBlockly: { secret: true } }).returning();
  assert(dedicated);
  const serverEvents = Promise.all([nextEvent(browser), nextEvent(client), nextEvent(viewerSocket)]);
  broadcast({ type: 'server:created', payload: new ServerResource(dedicated).toArray() });
  const [adminEvent, desktopEvent, viewerEvent] = await serverEvents;
  assert.equal(adminEvent.type, 'server:created');
  assert.equal(desktopEvent.type, 'server:created');
  assert.equal(viewerEvent.type, 'server:created');
  assert.deepEqual([viewerEvent.payload.sourceRepoGeneration, viewerEvent.payload.sourceRevision, viewerEvent.payload.sourceRevisionDigest], ['generation', 7, 'digest']);
  assert.equal(adminEvent.payload.play, 'secret');
  assert.equal(viewerEvent.payload.play, null);
  assert.equal(viewerEvent.payload.playBlockly, null);
  const deleted = await mutate('DELETE', `/${id}`);
  assert.deepEqual(deleted, { type: 'game:deleted', payload: { id } });

  const closed = closedCode(client);
  await invalidateSession(desktop.session.id);
  client.pong();
  assert.equal(await closed, 4001);
  await rejected({ Authorization: `Bearer ${desktop.token}` });
} catch (error) {
  console.error(error);
  throw error;
} finally {
  for (const socket of clients) socket.terminate();
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
