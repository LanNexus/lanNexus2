import type { NextFunction, Request, Response } from 'express';
import { isIP } from 'node:net';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { agents, serverRcon, servers } from '@/db/schema';
import { AppError, BadGatewayError, BadRequestError, ConflictError, NotFoundError, ServiceUnavailableError, UnauthorizedError } from '@/shared/errors';
import { parseServerId } from '@/modules/servers/parse-id';
import { getRconProtocol, RconExecutionError } from './protocols';

export const rconCommandSchema = z.object({
  command: z.string().min(1).max(8192).refine((value) => !!value.trim() && !value.includes('\0')),
}).strict();

const active = new Set<number>();
const attempts = new Map<string, { count: number; expiresAt: number }>();

class RconRateLimitError extends AppError {
  readonly statusCode = 429;
  readonly code = 'RATE_LIMITED';
}

class RconUncertainError extends AppError {
  readonly statusCode = 502;
  readonly code = 'RCON_UNCERTAIN';
}

export function rconRateLimit(req: Request, res: Response, next: NextFunction) {
  if (!req.sessionId) return next(new UnauthorizedError());
  const now = Date.now();
  for (const [key, value] of attempts) if (value.expiresAt <= now) attempts.delete(key);
  const entry = attempts.get(req.sessionId) ?? { count: 0, expiresAt: now + 60_000 };
  if (!attempts.has(req.sessionId) && attempts.size >= 10_000) {
    res.setHeader('Retry-After', '1');
    return next(new ServiceUnavailableError('RCON is busy; retry later'));
  }
  entry.count++;
  attempts.set(req.sessionId, entry);
  if (entry.count > 60) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.expiresAt - now) / 1000))));
    return next(new RconRateLimitError('Too many RCON requests'));
  }
  next();
}

export async function executeRconCommand(req: Request, res: Response) {
  const id = parseServerId(String(req.params.id));
  const row = db.select({ server: servers, agent: agents, settings: serverRcon }).from(servers)
    .leftJoin(agents, eq(servers.agentId, agents.id))
    .leftJoin(serverRcon, eq(servers.id, serverRcon.serverId))
    .where(eq(servers.id, id)).get();
  if (!row) throw new NotFoundError('Server not found');
  if (!row.settings?.password) throw new BadRequestError('RCON is not configured');
  const protocol = getRconProtocol(row.settings.protocol);
  if (!protocol) throw new BadRequestError('Unsupported RCON protocol');
  const { command } = req.body as z.infer<typeof rconCommandSchema>;
  if (Buffer.byteLength(command, 'utf8') > protocol.maxCommandBytes) throw new BadRequestError('RCON command is too long');
  if (!protocol.validateCommand(command)) throw new BadRequestError('RCON command is invalid for this protocol');
  if (row.server.status !== 'running' || row.agent?.status !== 'online') {
    throw new ConflictError('Server is not running on an online assigned agent');
  }
  if (!row.agent.ip || !isIP(row.agent.ip)) throw new BadRequestError('Assigned agent has no valid IP address');
  if (!Number.isInteger(row.settings.port) || row.settings.port < 1 || row.settings.port > 65535) throw new BadRequestError('RCON port is invalid');
  if (active.has(id) || active.size >= 4) {
    res.setHeader('Retry-After', '1');
    throw new ServiceUnavailableError('RCON is busy; retry later');
  }
  active.add(id);
  try {
    res.status(200);
    return { output: await protocol.execute({ host: row.agent.ip, port: row.settings.port, password: row.settings.password }, command) };
  } catch (error) {
    if (error instanceof RconExecutionError) {
      if (error.kind === 'uncertain') throw new RconUncertainError(error.message);
      throw new BadGatewayError(error.message);
    }
    throw new RconUncertainError('RCON response was not received; the command may have run');
  } finally {
    active.delete(id);
  }
}