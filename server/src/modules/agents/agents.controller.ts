import type { Request } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { like } from '../../shared/utils/like';
import { db } from '../../db/client';
import { agents, agentLogs } from '../../db/schema';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors';
import { parsePagination, buildMeta } from '../../shared/utils/pagination';
import { isUniqueConstraintError } from '../../db/errors';
import { AgentResource, AgentLogResource } from './agents.resource';
import type {
  CreateAgentInput,
  UpdateAgentInput,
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
      ip: input.ip,
      status: input.status ?? 'offline',
      version: input.version ?? null,
    }).returning();

    return AgentResource.make(row!);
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
  if (input.ip !== undefined) updates.ip = input.ip;
  if (input.status !== undefined) updates.status = input.status;
  if (input.version !== undefined) updates.version = input.version;

  try {
    await db.update(agents).set(updates).where(eq(agents.id, id));
  } catch (err) {
    if (isUniqueConstraintError(err)) throw new ConflictError('An agent with that name already exists');
    throw err;
  }

  const [row] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
  return AgentResource.make(row!);
}

export async function deleteAgent(req: Request) {
  const id = parseId(String(req.params.id));
  const [existing] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Agent not found');

  await db.delete(agents).where(eq(agents.id, id));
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

  const [rows, countResult] = await Promise.all([
    db.select().from(agentLogs).where(where).orderBy(desc(agentLogs.timestamp), desc(agentLogs.id)).limit(perPage).offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(agentLogs).where(where),
  ]);

  const total = Number(countResult[0]?.total ?? 0);

  return {
    items: AgentLogResource.collection(rows),
    meta: buildMeta(total, page, perPage),
  };
}

export async function createAgentLog(req: Request) {
  const agentId = parseId(String(req.params.id));
  const input = req.body as CreateAgentLogInput;

  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent) throw new NotFoundError('Agent not found');

  const [row] = await db.insert(agentLogs).values({
    agentId,
    level: input.level ?? 'info',
    message: input.message,
  }).returning();

  return AgentLogResource.make(row!);
}
