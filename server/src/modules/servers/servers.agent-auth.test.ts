import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import type { Request } from 'express';
import * as schema from '../../db/schema';
import { agents, games, servers } from '../../db/schema';
import { BadRequestError } from '../../shared/errors';

// The lifecycle controllers import the db singleton and broadcast directly.
// Swap the db for an isolated in-memory database (real schema, real migrations)
// and replace the WebSocket broadcast with a no-op (no WS server in tests).
const sqlite = new Database(':memory:');
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../db/migrations') });

mock.module('../../db/client', () => ({ db }));
mock.module('../../ws', () => ({ broadcast: () => {}, initWebSocketServer: () => {} }));

const { updateInstallStatus, updateRunStatus, heartbeat } = await import('./servers.lifecycle');

function reportRequest(
  id: number,
  body: Record<string, unknown>,
  agent?: { id: number },
): Request {
  return { params: { id: String(id) }, body, agent } as unknown as Request;
}

async function expectWrongAgent(promise: Promise<unknown>): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(BadRequestError);
  expect((caught as Error).message).toContain('assigned to another agent');
}

describe('agent-facing server status reporting', () => {
  let gameId: string;
  let agentAId: number;
  let agentBId: number;
  let serverId: number;

  beforeAll(async () => {
    const [game] = await db
      .insert(games)
      .values({ id: 'game-agent-auth', name: 'Auth Game', type: 'fps' })
      .returning();
    const [agentA] = await db
      .insert(agents)
      .values({ name: 'Agent A', os: 'linux', ip: '192.168.1.10' })
      .returning();
    const [agentB] = await db
      .insert(agents)
      .values({ name: 'Agent B', os: 'linux', ip: '192.168.1.11' })
      .returning();
    const [server] = await db
      .insert(servers)
      .values({ name: 'Auth Server', gameId: game!.id, agentId: agentA!.id })
      .returning();

    gameId = game!.id;
    agentAId = agentA!.id;
    agentBId = agentB!.id;
    serverId = server!.id;
  });

  afterAll(() => {
    sqlite.close();
  });

  it('seeds a server assigned to agent A', async () => {
    const [row] = await db.select().from(servers).where(eq(servers.id, serverId)).limit(1);
    expect(row?.gameId).toBe(gameId);
    expect(row?.agentId).toBe(agentAId);
    expect(agentBId).not.toBe(agentAId);
  });

  describe('updateInstallStatus', () => {
    it('rejects an agent that does not own the server', async () => {
      await expectWrongAgent(
        updateInstallStatus(reportRequest(serverId, { isInstalled: true }, { id: agentBId })),
      );
    });

    it('accepts the owning agent', async () => {
      const result = (await updateInstallStatus(
        reportRequest(serverId, { isInstalled: true, installStatus: 'idle' }, { id: agentAId }),
      )) as Record<string, unknown>;

      expect(result.id).toBe(serverId);
      expect(result.isInstalled).toBe(true);
      expect(result.installStatus).toBe('idle');
    });
  });

  describe('updateRunStatus', () => {
    it('rejects an agent that does not own the server', async () => {
      await expectWrongAgent(
        updateRunStatus(
          reportRequest(serverId, { status: 'running', currentPlayers: 2 }, { id: agentBId }),
        ),
      );
    });

    it('accepts the owning agent and reconciles the install state', async () => {
      const result = (await updateRunStatus(
        reportRequest(serverId, { status: 'running', currentPlayers: 2 }, { id: agentAId }),
      )) as Record<string, unknown>;

      expect(result.id).toBe(serverId);
      expect(result.status).toBe('running');
      expect(result.currentPlayers).toBe(2);
      expect(result.isInstalled).toBe(true);
      expect(result.installStatus).toBe('idle');
    });
  });

  describe('heartbeat', () => {
    it('rejects an agent that does not own the server', async () => {
      await expectWrongAgent(
        heartbeat(reportRequest(serverId, { currentPlayers: 1 }, { id: agentBId })),
      );
    });

    it('accepts the owning agent and updates the player count', async () => {
      const result = (await heartbeat(
        reportRequest(serverId, { currentPlayers: 3 }, { id: agentAId }),
      )) as Record<string, unknown>;

      expect(result.id).toBe(serverId);
      expect(result.currentPlayers).toBe(3);
    });
  });
});
