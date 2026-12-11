import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import type { Request } from 'express';
import path from 'node:path';
import * as schema from '@/db/schema';
import { agents, games, servers } from '@/db/schema';

const sqlite = new Database(':memory:');
sqlite.run('PRAGMA foreign_keys = ON');
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../db/migrations') });
mock.module('../../db/client', () => ({ db }));

const { createServer, updateServer } = await import('./servers.controller');
const { updateGame } = await import('../games/games.controller');

function request(body: object, id?: string): Request {
  return { body, params: { id }, user: { id: 1, role: 'admin' } } as unknown as Request;
}

describe('same-game server port assignments', () => {
  let agentId: number;
  let otherAgentId: number;

  beforeEach(() => {
    db.delete(servers).run();
    db.delete(games).run();
    db.delete(agents).run();
    db.insert(games).values({ id: 'game', name: 'Game', type: 'fps', queryPort: 27015 }).run();
    agentId = db.insert(agents).values({ name: 'Host', os: 'linux', ip: '127.0.0.1' }).returning().get()!.id;
    otherAgentId = db.insert(agents).values({ name: 'Other host', os: 'linux', ip: '127.0.0.2' }).returning().get()!.id;
  });

  afterAll(() => sqlite.close());

  it('allows different ports and rejects overlapping launch or query ports', async () => {
    await createServer(request({ gameId: 'game', agentId, serverPort: 27016, queryPort: 27015 }));
    await createServer(request({ gameId: 'game', agentId, serverPort: 27018, queryPort: 27017 }));
    await expect(createServer(request({ gameId: 'game', agentId, serverPort: 27019, queryPort: 27015 })))
      .rejects.toThrow('Port 27015');
    await expect(createServer(request({ gameId: 'game', agentId, serverPort: 27015, queryPort: 27020 })))
      .rejects.toThrow('Port 27015');
    await createServer(request({ gameId: 'game', agentId: otherAgentId, serverPort: 27016, queryPort: 27015 }));
    expect(db.select().from(servers).all()).toHaveLength(3);
  });

  it('checks updates and assignments using inherited game query ports', async () => {
    const first = await createServer(request({ gameId: 'game', agentId, serverPort: 27016 }));
    const second = await createServer(request({ gameId: 'game', serverPort: 27018, queryPort: 27017 }));
    await updateServer(request({ agentId }, String(second.id)));
    await expect(updateServer(request({ queryPort: 27015 }, String(second.id)))).rejects.toThrow('Port 27015');
    await expect(updateServer(request({ agentId: otherAgentId }, String(first.id)))).resolves.toBeDefined();
    await updateServer(request({ queryPort: 27015 }, String(second.id)));
  });

  it('allows unspecified ports but rejects a game default that creates a collision', async () => {
    db.update(games).set({ queryPort: null }).run();
    await createServer(request({ gameId: 'game', agentId }));
    await createServer(request({ gameId: 'game', agentId }));
    await expect(updateGame(request({ queryPort: 27015 }, 'game'))).rejects.toThrow('Port 27015');
    expect(db.select().from(games).get()!.queryPort).toBeNull();
    expect(db.select().from(servers).all().every(server => server.queryPort === null)).toBe(true);
  });

  it('serializes competing creations with the same ports', async () => {
    const results = await Promise.allSettled([
      createServer(request({ gameId: 'game', agentId, serverPort: 27016, queryPort: 27015 })),
      createServer(request({ gameId: 'game', agentId, serverPort: 27016, queryPort: 27015 })),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(db.select().from(servers).all()).toHaveLength(1);
  });

  it('rejects running or transitioning servers without an assigned agent', async () => {
    await expect(createServer(request({ gameId: 'game', status: 'running' })))
      .rejects.toThrow('An unassigned server cannot be running or transitioning');
    const server = await createServer(request({ gameId: 'game' }));
    await expect(updateServer(request({ status: 'starting' }, String(server.id))))
      .rejects.toThrow('An unassigned server cannot be running or transitioning');
    expect(db.select().from(servers).get()?.status).toBe('stopped');
  });
});