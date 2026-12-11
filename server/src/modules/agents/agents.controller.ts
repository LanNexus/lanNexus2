import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { like } from '../../shared/utils/like';
import { db } from '../../db/client';
import { agents, agentLogs, games, serverReadiness, servers } from '../../db/schema';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors';
import { parsePagination, buildMeta } from '../../shared/utils/pagination';
import { isUniqueConstraintError } from '../../db/errors';
import { hashToken } from '../../auth/crypto';
import { closeAgentSockets } from '../../ws/agent';
import { broadcast } from '../../ws';
import { forgetReadiness } from '../servers/servers.readiness';
import { cancelServerMaintenance } from '../servers/servers.lifecycle';
import { ServerResource } from '../servers/servers.resource';
import { extractAgentToken } from '../../middleware/agent-auth';
import { AgentResource, AgentLogResource } from './agents.resource';
import { persistAgentLog } from './log-retention';
import type {
  CreateAgentInput,
  UpdateAgentInput,
  RegisterAgentInput,
  ListAgentsQuery,
  CreateAgentLogInput,
  ListAgentLogsQuery,
} from './agents.validation';

function parseId(raw: string): number {
  if (!/^\d+$/.test(raw)) throw new BadRequestError('Invalid agent id');
  const id = Number.parseInt(raw, 10);
  if (id <= 0) throw new BadRequestError('Invalid agent id');
  return id;
}

export async function listAgents(req: Request) {
  const query = req.query as unknown as ListAgentsQuery;
  const { page, perPage, offset } = parsePagination(query);

  const conditions = [];
  if (query.search) conditions.push(like(agents.name, query.search));
  if (query.status) conditions.push(eq(agents.status, query.status));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, countResult] = await Promise.all([
    db.select().from(agents).where(where).orderBy(desc(agents.createdAt), desc(agents.id)).limit(perPage).offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(agents).where(where),
  ]);

  const total = Number(countResult[0]?.total ?? 0);

  return {
    items: AgentResource.collection(rows),
    meta: buildMeta(total, page, perPage),
  };
}

export async function getAgent(req: Request) {
  const id = parseId(String(req.params.id));
  const [row] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
  if (!row) throw new NotFoundError('Agent not found');
  return AgentResource.make(row);
}

export async function createAgent(req: Request) {
  const input = req.body as CreateAgentInput;

  const [existing] = await db.select().from(agents).where(eq(agents.name, input.name)).limit(1);
  if (existing) throw new ConflictError('An agent with that name already exists');

  try {
    const [row] = await db.insert(agents).values({
      name: input.name,
      os: input.os,
      hostname: input.hostname ?? null,
      ip: input.ip,
      apiPort: input.apiPort ?? null,
      status: input.status ?? 'offline',
      version: input.version ?? null,
    }).returning();

    return AgentResource.make(row!);
  } catch (err) {
    if (isUniqueConstraintError(err)) throw new ConflictError('An agent with that name already exists');
    throw err;
  }
}

/**
 * Self-registration endpoint used by agents. A valid bearer token (or
 * `?token=`) refreshes the matching agent; otherwise a new agent is created
 * with a freshly generated token. Returns the token so the agent can store it.
 */
export async function registerAgent(req: Request) {
  const input = req.body as RegisterAgentInput;
  const token = extractAgentToken(req);

  if (token) {
    const [existing] = await db.select().from(agents).where(eq(agents.token, hashToken(token))).limit(1);
    if (existing) {
      const updates: Partial<typeof agents.$inferInsert> = { lastSeen: new Date() };
      if (input.name !== undefined) updates.name = input.name;
      if (input.os !== undefined) updates.os = input.os;
      if (input.hostname !== undefined) updates.hostname = input.hostname;
      if (input.ip !== undefined) updates.ip = input.ip;
      if (input.apiPort !== undefined) updates.apiPort = input.apiPort;
      if (input.version !== undefined) updates.version = input.version;

      try {
        await db.update(agents).set(updates).where(eq(agents.id, existing.id));
      } catch (err) {
        if (isUniqueConstraintError(err)) throw new ConflictError('An agent with that name already exists');
        throw err;
      }

      const [row] = await db.select().from(agents).where(eq(agents.id, existing.id)).limit(1);
      if (!row) throw new NotFoundError('Agent not found');
      return { agent: AgentResource.make(row), token };
    }
  }

  const [duplicate] = await db.select().from(agents).where(eq(agents.name, input.name)).limit(1);

  // An admin-created agent has no token. Adopt it by name and issue one so the
  // agent can authenticate without an admin having to copy a secret.
  if (duplicate && duplicate.token === null) {
    const newToken = randomBytes(32).toString('hex');
    const updates: Partial<typeof agents.$inferInsert> = {
      token: hashToken(newToken),
      lastSeen: new Date(),
    };
    if (input.os !== undefined) updates.os = input.os;
    if (input.hostname !== undefined) updates.hostname = input.hostname;
    if (input.ip !== undefined) updates.ip = input.ip;
    if (input.apiPort !== undefined) updates.apiPort = input.apiPort;
    if (input.version !== undefined) updates.version = input.version;

    const [row] = await db.update(agents).set(updates).where(eq(agents.id, duplicate.id)).returning();
    if (!row) throw new NotFoundError('Agent not found');
    return { agent: AgentResource.make(row), token: newToken };
  }

  if (duplicate) throw new ConflictError('An agent with that name already exists');

  const newToken = randomBytes(32).toString('hex');
  const remoteAddress = req.socket?.remoteAddress?.replace(/^::ffff:/, '');
  const ip = input.ip ?? remoteAddress ?? '127.0.0.1';

  try {
    const [row] = await db.insert(agents).values({
      name: input.name,
      os: input.os,
      hostname: input.hostname ?? null,
      ip,
      apiPort: input.apiPort ?? null,
      token: hashToken(newToken),
      status: 'offline',
      version: input.version ?? null,
      lastSeen: new Date(),
    }).returning();

    return { agent: AgentResource.make(row!), token: newToken };
  } catch (err) {
    if (isUniqueConstraintError(err)) throw new ConflictError('An agent with that name already exists');
    throw err;
  }
}

export async function updateAgent(req: Request) {
  const id = parseId(String(req.params.id));
  const input = req.body as UpdateAgentInput;

  const [existing] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Agent not found');

  if (input.name && input.name !== existing.name) {
    const [duplicate] = await db.select().from(agents).where(eq(agents.name, input.name)).limit(1);
    if (duplicate) throw new ConflictError('An agent with that name already exists');
  }

  const updates: Partial<typeof agents.$inferInsert> = {};
  if (input.name !== undefined) updates.name = input.name;
  if (input.os !== undefined) updates.os = input.os;
  if (input.hostname !== undefined) updates.hostname = input.hostname;
  if (input.ip !== undefined) updates.ip = input.ip;
  if (input.apiPort !== undefined) updates.apiPort = input.apiPort;
  if (input.status !== undefined) updates.status = input.status;
  if (input.version !== undefined) updates.version = input.version;

  try {
    await db.update(agents).set(updates).where(eq(agents.id, id));
  } catch (err) {
    if (isUniqueConstraintError(err)) throw new ConflictError('An agent with that name already exists');
    throw err;
  }

  const [row] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
  if (!row) throw new NotFoundError('Agent not found');
  return AgentResource.make(row);
}

export async function deleteAgent(req: Request) {
  const id = parseId(String(req.params.id));
  const [existing] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Agent not found');

  // Drop any live WebSocket before the row (and its logs) disappear.
  closeAgentSockets(id);
  const affected = db.transaction((tx) => {
    const rows = tx.update(servers).set({
      agentId: null, status: 'stopped', installStatus: 'idle', isInstalled: false,
      pid: null, currentPlayers: null, autoStart: false,
    }).where(eq(servers.agentId, id)).returning().all();
    for (const row of rows) {
      tx.delete(serverReadiness).where(eq(serverReadiness.serverId, row.id)).run();
    }
    tx.delete(agents).where(eq(agents.id, id)).run();
    return rows;
  });
  for (const row of affected) {
    forgetReadiness(row.id);
    cancelServerMaintenance(row.id);
    const game = db.select({ name: games.name }).from(games).where(eq(games.id, row.gameId)).get();
    broadcast({ type: 'server:updated', payload: { ...ServerResource.make({ ...row, gameName: game?.name }), agent: null } as never });
  }
}

export async function listAgentLogs(req: Request) {
  const agentId = parseId(String(req.params.id));
  const query = req.query as unknown as ListAgentLogsQuery;
  const { page, perPage, offset } = parsePagination(query);

  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent) throw new NotFoundError('Agent not found');

  const where = query.level
    ? and(eq(agentLogs.agentId, agentId), eq(agentLogs.level, query.level))
    : eq(agentLogs.agentId, agentId);

  // IDs track insertion order, unlike the agent-supplied timestamp. Read the
  // watermark, count, and page in one SQLite snapshot for live reconciliation.
  const { rows, total, snapshotWatermark } = db.transaction((tx) => {
    const counts = tx.select({
      total: sql<number>`count(*)`,
      watermark: sql<number>`coalesce(max(${agentLogs.id}), 0)`,
    }).from(agentLogs).where(where).get();
    const rows = tx.select().from(agentLogs).where(where)
      .orderBy(desc(agentLogs.timestamp), desc(agentLogs.id))
      .limit(perPage).offset(offset).all();
    return { rows, total: Number(counts?.total ?? 0),
      snapshotWatermark: Number(counts?.watermark ?? 0) };
  });

  return {
    items: AgentLogResource.collection(rows),
    meta: buildMeta(total, page, perPage),
    snapshotWatermark,
  };
}

export async function createAgentLog(req: Request) {
  const agentId = parseId(String(req.params.id));
  const input = req.body as CreateAgentLogInput;

  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent) throw new NotFoundError('Agent not found');

  const row = persistAgentLog(db, {
    agentId,
    level: input.level ?? 'info',
    message: input.message,
  });

  return AgentLogResource.make(row);
}
