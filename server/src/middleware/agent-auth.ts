import type { Request, Response, NextFunction } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/client';
import { agents, type Agent } from '../db/schema';
import { UnauthorizedError } from '../shared/errors';
import { asyncHandler } from '../shared/utils/async-handler';
import { hashToken } from '../auth/crypto';

/**
 * Anything that carries HTTP headers. Matches both Express requests and the
 * raw `IncomingMessage` from a WebSocket upgrade handshake.
 */
interface TokenSource {
  headers: Record<string, string | string[] | undefined>;
}

/**
 * Extract an agent bearer token from the Authorization header. Returns
 * undefined when it is not present. Tokens are never accepted in the query
 * string, where they could leak through logs and proxies.
 */
export function extractAgentToken(req: TokenSource): string | undefined {
  const header = req.headers.authorization;
  if (typeof header === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match?.[1]) return match[1];
  }
  return undefined;
}

/**
 * Authenticate an agent-facing HTTP route by its bearer token. Agents have no
 * user session, so this replaces `authenticate` on trusted-LAN endpoints.
 * Tokens are stored as SHA-256 hashes, so the presented token is hashed before
 * the lookup.
 */
export const agentAuth = asyncHandler(async (req: Request, _res: Response, next: NextFunction) => {
  const token = extractAgentToken(req);
  if (!token) throw new UnauthorizedError('Invalid agent token');

  const [agent] = await db.select().from(agents).where(eq(agents.token, hashToken(token))).limit(1);
  if (!agent) throw new UnauthorizedError('Invalid agent token');

  req.agent = agent;
  next();
});

declare global {
  namespace Express {
    interface Request {
      agent?: Agent;
    }
  }
}
