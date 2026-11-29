import type { NextFunction, Request, Response } from 'express';
import { AppError, ServiceUnavailableError, UnauthorizedError } from '@/shared/errors';
import { listGameServers, verifyGameServerConnection } from '@/modules/servers/servers.matchmaking.service';
import { MatchmakingConnectionResource } from '@/modules/servers/servers.matchmaking.resource';
import { matchmakingGameParamsSchema, matchmakingListQuerySchema, type MatchmakingConnectionParams } from '@/modules/servers/servers.matchmaking.validation';

const attempts = new Map<string, { count: number; expiresAt: number }>();

class MatchmakingRateLimitError extends AppError {
  readonly statusCode = 429;
  readonly code = 'RATE_LIMITED';
}

export function noMatchmakingCache(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('Cache-Control', 'no-store');
  next();
}

export function matchmakingRateLimit(req: Request, res: Response, next: NextFunction) {
  if (!req.sessionId) return next(new UnauthorizedError());
  const now = Date.now();
  for (const [key, value] of attempts) if (value.expiresAt <= now) attempts.delete(key);
  const entry = attempts.get(req.sessionId) ?? { count: 0, expiresAt: now + 60_000 };
  if (!attempts.has(req.sessionId) && attempts.size >= 10_000) {
    res.setHeader('Retry-After', '1');
    return next(new ServiceUnavailableError('Server verification is busy; retry in one second'));
  }
  entry.count++;
  attempts.set(req.sessionId, entry);
  if (entry.count > 60) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.expiresAt - now) / 1000))));
    return next(new MatchmakingRateLimitError('Too many server verification requests; try again later'));
  }
  next();
}

export async function listGameServersController(req: Request) {
  const { id } = matchmakingGameParamsSchema.parse(req.params);
  return listGameServers(req, id, matchmakingListQuerySchema.parse(req.query));
}

export async function getGameServerConnection(req: Request, res: Response) {
  const { id, serverId } = req.params as unknown as MatchmakingConnectionParams;
  try {
    return MatchmakingConnectionResource.make(await verifyGameServerConnection(req, id, serverId));
  } catch (error) {
    if (error instanceof ServiceUnavailableError) res.setHeader('Retry-After', '1');
    throw error;
  }
}