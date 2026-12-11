import { afterAll, describe, expect, it, mock } from 'bun:test';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import type { Request, Response } from 'express';
import * as schema from '../../db/schema';
import { agents, games, serverReadiness, servers } from '../../db/schema';
import { ConflictError, UnauthorizedError } from '../../shared/errors';
import { hashToken } from '../../auth/crypto';

// The controller and auth middleware import the db singleton directly. Swap it
// for an isolated in-memory database (real schema, real migrations) so token
// handling can be exercised without touching the developer's database file.
const sqlite = new Database(':memory:');
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../db/migrations') });

mock.module('../../db/client', () => ({ db }));

const { deleteAgent, registerAgent } = await import('./agents.controller');
const { agentAuth, extractAgentToken } = await import('../../middleware/agent-auth');
const { recoverUnassignedServers } = await import('../servers/servers.readiness');

function registerRequest(
  body: Record<string, unknown>,
  token?: string,
  remoteAddress?: string,
): Request {
  return {
    body,
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    socket: remoteAddress === undefined ? undefined : { remoteAddress },
  } as unknown as Request;
}

function authRequest(token?: string, queryToken?: string): Request {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  return { headers, query: queryToken === undefined ? {} : { token: queryToken } } as unknown as Request;
}

/** Run the async auth middleware and capture the error passed to next(). */
function runAuth(req: Request): Promise<{ agent?: unknown; error?: unknown }> {
  return new Promise((resolve) => {
    void agentAuth(req, {} as Response, (error?: unknown) => {
      resolve({ agent: (req as { agent?: unknown }).agent, error });
    });
  });
}

async function storedAgent(id: number) {
  const [row] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
  return row;
}

describe('registerAgent', () => {
  it('returns an agent and token, stores a SHA-256 hash, and never serializes the token', async () => {
    const result = (await registerAgent(
      registerRequest({ name: 'First Agent', os: 'linux', ip: '192.168.1.10' }),
    )) as { agent: Record<string, unknown>; token: string };

    expect(typeof result.token).toBe('string');
    expect(result.token).toHaveLength(64);
    expect(result.agent).not.toHaveProperty('token');
    expect(JSON.stringify(result.agent)).not.toContain(result.token);

    const stored = await storedAgent(Number(result.agent.id));
    expect(stored?.token).not.toBe(result.token);
    expect(stored?.token).toHaveLength(64);
    expect(stored?.token).toBe(hashToken(result.token));
  });

  it('re-registers with the raw token, returns the same token, and updates provided fields', async () => {
    const first = (await registerAgent(
      registerRequest({ name: 'Re Register', os: 'linux', ip: '192.168.1.11' }),
    )) as { agent: Record<string, unknown>; token: string };

    const second = (await registerAgent(
      registerRequest(
        { name: 'Re Register', os: 'linux', hostname: 'updated-host', version: '2.0.0' },
        first.token,
      ),
    )) as { agent: Record<string, unknown>; token: string };

    expect(second.token).toBe(first.token);
    expect(second.agent.id).toBe(first.agent.id);
    expect(second.agent.hostname).toBe('updated-host');
    expect(second.agent.version).toBe('2.0.0');

    const stored = await storedAgent(Number(first.agent.id));
    expect(stored?.hostname).toBe('updated-host');
    expect(stored?.token).toBe(hashToken(first.token));
  });

  it('rejects a duplicate name without a token', async () => {
    await registerAgent(registerRequest({ name: 'Duplicate Agent', os: 'linux', ip: '192.168.1.12' }));

    let caught: unknown;
    try {
      await registerAgent(
        registerRequest({ name: 'Duplicate Agent', os: 'linux', ip: '192.168.1.12' }),
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ConflictError);
    expect((caught as Error).message).toContain('already exists');
  });

  it('adopts an admin-created tokenless agent by name and issues a new token', async () => {
    const [adopted] = await db
      .insert(agents)
      .values({ name: 'Adopt Me', os: 'windows', ip: '192.168.1.13', token: null })
      .returning();

    const result = (await registerAgent(
      registerRequest({ name: 'Adopt Me', os: 'windows', ip: '192.168.1.13' }),
    )) as { agent: Record<string, unknown>; token: string };

    expect(result.agent.id).toBe(adopted!.id);
    expect(result.token).toHaveLength(64);

    const stored = await storedAgent(adopted!.id);
    expect(stored?.token).toBe(hashToken(result.token));
  });

  it('falls back to the socket remote address (stripping ::ffff:) when ip is omitted', async () => {
    const result = (await registerAgent(
      registerRequest({ name: 'Socket Agent', os: 'linux' }, undefined, '::ffff:192.168.1.50'),
    )) as { agent: Record<string, unknown> };

    expect(result.agent.ip).toBe('192.168.1.50');
    const stored = await storedAgent(Number(result.agent.id));
    expect(stored?.ip).toBe('192.168.1.50');
  });

  it('falls back to loopback when neither ip nor a remote address is available', async () => {
    const result = (await registerAgent(
      registerRequest({ name: 'Loopback Agent', os: 'linux' }),
    )) as { agent: Record<string, unknown> };

    expect(result.agent.ip).toBe('127.0.0.1');
  });
});

describe('deleteAgent', () => {
  it('unassigns servers and clears lifecycle state when their agent is deleted', async () => {
    const [agent] = await db.insert(agents).values({
      name: 'Deleted Agent', os: 'linux', ip: '192.168.1.30',
    }).returning();
    const [game] = await db.insert(games).values({ id: crypto.randomUUID(), name: 'Deleted Agent Game', type: 'Custom' }).returning();
    const [server] = await db.insert(servers).values({
      name: 'Stuck Server', gameId: game!.id, agentId: agent!.id,
      status: 'stopping', installStatus: 'installing', isInstalled: true,
      pid: 1234, currentPlayers: 3, autoStart: true,
    }).returning();
    await db.insert(serverReadiness).values({ serverId: server!.id, attemptId: 'old-attempt', deadlineMs: Date.now() });

    await deleteAgent({ params: { id: String(agent!.id) } } as unknown as Request);

    const [updated] = await db.select().from(servers).where(eq(servers.id, server!.id));
    expect(updated).toMatchObject({
      agentId: null, status: 'stopped', installStatus: 'idle', isInstalled: false,
      pid: null, currentPlayers: null, autoStart: false,
    });
    expect(await db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server!.id))).toHaveLength(0);
  });

  it('repairs previously unassigned servers without altering assigned servers', async () => {
    const [agent] = await db.insert(agents).values({
      name: 'Remaining Agent', os: 'linux', ip: '192.168.1.31',
    }).returning();
    const [game] = await db.insert(games).values({ id: crypto.randomUUID(), name: 'Orphan Game', type: 'Custom' }).returning();
    const [orphan] = await db.insert(servers).values({
      name: 'Previously Orphaned', gameId: game!.id, status: 'stopping',
      installStatus: 'installing', isInstalled: true, pid: 1234, currentPlayers: 2, autoStart: true,
    }).returning();
    const [assigned] = await db.insert(servers).values({
      name: 'Still Assigned', gameId: game!.id, agentId: agent!.id,
      status: 'running', isInstalled: true, pid: 4321,
    }).returning();
    await db.insert(serverReadiness).values({ serverId: orphan!.id, attemptId: 'orphan-attempt', deadlineMs: Date.now() });

    expect(recoverUnassignedServers()).toBe(1);
    const [updated] = await db.select().from(servers).where(eq(servers.id, orphan!.id));
    expect(updated).toMatchObject({
      agentId: null, status: 'stopped', installStatus: 'idle', isInstalled: false,
      pid: null, currentPlayers: null, autoStart: false,
    });
    expect(await db.select().from(serverReadiness).where(eq(serverReadiness.serverId, orphan!.id))).toHaveLength(0);
    const [untouched] = await db.select().from(servers).where(eq(servers.id, assigned!.id));
    expect(untouched).toMatchObject({ agentId: agent!.id, status: 'running', isInstalled: true, pid: 4321 });
    expect(recoverUnassignedServers()).toBe(0);
  });
});

describe('agentAuth', () => {
  it('accepts a valid token and sets req.agent', async () => {
    const registered = (await registerAgent(
      registerRequest({ name: 'Auth Agent', os: 'linux', ip: '192.168.1.20' }),
    )) as { agent: Record<string, unknown>; token: string };

    const req = authRequest(registered.token);
    const { error, agent } = await runAuth(req);

    expect(error).toBeUndefined();
    expect(agent).toBeDefined();
    expect((agent as { id: number }).id).toBe(Number(registered.agent.id));
  });

  it('rejects a missing token', async () => {
    const { error } = await runAuth(authRequest());
    expect(error).toBeInstanceOf(UnauthorizedError);
  });

  it('rejects an invalid token', async () => {
    const { error } = await runAuth(authRequest('not-a-real-token'));
    expect(error).toBeInstanceOf(UnauthorizedError);
  });

  it('ignores a valid token supplied only in the query string', async () => {
    const registered = (await registerAgent(
      registerRequest({ name: 'Query Token Agent', os: 'linux', ip: '192.168.1.21' }),
    )) as { agent: Record<string, unknown>; token: string };

    const req = authRequest(undefined, registered.token);
    expect(extractAgentToken(req)).toBeUndefined();

    const { error } = await runAuth(req);
    expect(error).toBeInstanceOf(UnauthorizedError);
  });
});

afterAll(() => {
  sqlite.close();
});
