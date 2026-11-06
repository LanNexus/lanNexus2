import type { Request, Response, NextFunction } from 'express';
import { validateSessionToken, parseSessionCookie, createSessionCookie, clearSessionCookie } from '../auth/session';
import { UnauthorizedError } from '../shared/errors';
import { asyncHandler } from '../shared/utils/async-handler';

// Express 4 does not catch async middleware rejections, so wrap it to forward
// errors (e.g. a database failure) to the error handler instead of hanging.
export const authenticate = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const token = parseSessionCookie(req.headers.cookie);
  if (!token) {
    return next(new UnauthorizedError('No session cookie'));
  }

  const { session, user, fresh } = await validateSessionToken(token);
  if (!session || !user) {
    res.setHeader('Set-Cookie', clearSessionCookie());
    return next(new UnauthorizedError('Invalid or expired session'));
  }

  if (fresh) {
    res.setHeader('Set-Cookie', createSessionCookie(token));
  }

  req.user = user;
  req.sessionId = session.id;
  next();
});

declare global {
  namespace Express {
    interface Request {
      user?: { id: number; email: string; displayName: string | null; role: string; avatarOptions: Record<string, unknown> | null; themeMode: string };
      sessionId?: string;
    }
  }
}
