import type { Request, Response, NextFunction } from 'express';
import { createSessionCookie, clearSessionCookie, parseSessionCookie } from '../auth/session';
import { UnauthorizedError } from '../shared/errors';
import { resolveRequestSession } from '@/auth/request-session';
import type { SessionUser } from '@/auth/session';

export function optionalAuthenticate(req: Request, res: Response, next: NextFunction) {
  if (req.headers.authorization === undefined && !parseSessionCookie(req.headers.cookie)) {
    next();
    return;
  }
  return authenticate(req, res, next);
}

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  try {
    const { session, user, fresh, bearer, token } = await resolveRequestSession(req.headers);
    if (fresh && !bearer) res.setHeader('Set-Cookie', createSessionCookie(token));
    req.user = user;
    req.sessionId = session.id;
    req.sessionKind = session.kind;
    next();
  } catch (error) {
    if (error instanceof UnauthorizedError && req.headers.authorization === undefined) {
      res.setHeader('Set-Cookie', clearSessionCookie());
    }
    next(error);
  }
}

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
      sessionId?: string;
      sessionKind?: 'web' | 'desktop-basic' | 'desktop-discord';
    }
  }
}
