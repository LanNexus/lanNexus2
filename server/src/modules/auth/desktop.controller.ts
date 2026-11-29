import type { Request, Response, NextFunction } from 'express';
import { eq, and } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { basicCredentials, sessions } from '@/db/schema';
import { env } from '@/config';
import { hashToken } from '@/auth/crypto';
import { invalidateSession } from '@/auth/session';
import { createDiscordAuthURL, getDiscordClient } from '@/modules/oauth/discord-client';
import { isDiscordConfigured } from '@/modules/integrations/integrations.service';
import { AppError, ForbiddenError } from '@/shared/errors';
import { bindDesktopApproval, basicLogin, cancelDesktopLogin, getServerId, pendingDesktopLogin, pollDesktopLogin, startDesktopLogin } from '@/modules/auth/desktop.service';
import { basicLoginSchema, desktopStartSchema, desktopPollSchema, desktopForgetSchema } from '@/modules/auth/desktop.validation';
import { renderDesktopSignInPage } from '@/modules/auth/desktop.view';
import { getSignInBranding } from '@/modules/admin/branding';
import { cloudHandoffCallback, cloudIdentityOnline, cloudRegistrationRequired, identityEnabled } from '@/modules/cloud/cloud-identity.service';

const attempts = new Map<string, { count: number; expiresAt: number }>();

class RateLimitError extends AppError {
  readonly statusCode = 429;
  readonly code = 'RATE_LIMITED';
}

export function desktopRateLimit(req: Request, res: Response, next: NextFunction) {
  const now = Date.now();
  for (const [key, value] of attempts) if (value.expiresAt <= now) attempts.delete(key);
  const key = `${req.ip}:${req.path.startsWith('/auth/desktop/verify/') ? 'verify' : req.path}`;
  const entry = attempts.get(key) ?? { count: 0, expiresAt: now + 60_000 };
  entry.count++;
  attempts.set(key, entry);
  if (entry.count > 60) {
    res.setHeader('Retry-After', '60');
    return next(new RateLimitError('Too many desktop login requests; try again in a minute'));
  }
  next();
}

export function noDesktopCache(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

export async function desktopConfig() {
  const cloudEnabled = identityEnabled();
  const callback = cloudEnabled && cloudIdentityOnline() ? cloudHandoffCallback() : null;
  return {
    serverId: getServerId(), serverName: getSignInBranding().serverName,
    mode: isDiscordConfigured() ? 'discord' : 'basic', protocolVersion: 1,
    ...(cloudEnabled ? { cloudEnabled: true } : {}),
    ...(cloudRegistrationRequired() ? {
      cloudSignupUrl: new URL('/account?register=1', env.CLOUD_IDENTITY_URL!).href,
    } : {}),
    ...(callback ? {
      cloudSignInUrl: new URL(`${env.API_PREFIX}/auth/cloud/start`, callback.origin).href,
      cloudShareUrl: new URL(`${env.API_PREFIX}/auth/cloud/share`, callback.origin).href,
    } : {}),
  };
}

export async function desktopBasic(req: Request) {
  if (isDiscordConfigured()) throw new ForbiddenError('This server requires Discord sign-in');
  return basicLogin(basicLoginSchema.parse(req.body));
}

export async function desktopStart(req: Request) {
  if (!isDiscordConfigured()) throw new ForbiddenError('Discord is not enabled on this server');
  const login = startDesktopLogin(desktopStartSchema.parse(req.body));
  // Return a relative URL so the desktop uses its selected, trusted server origin.
  return { ...login, verificationUrl: `${env.API_PREFIX}/auth/desktop/verify/${login.requestId}` };
}

export async function desktopPoll(req: Request, res: Response) {
  if (!isDiscordConfigured()) throw new ForbiddenError('Discord is not enabled on this server');
  res.status(200);
  return pollDesktopLogin(desktopPollSchema.parse(req.body));
}

export async function desktopCancel(req: Request, res: Response) {
  cancelDesktopLogin(desktopPollSchema.parse(req.body));
  res.status(204);
}

export async function desktopVerify(req: Request, res: Response) {
  const discord = getDiscordClient();
  if (!discord) throw new ForbiddenError('Discord is not enabled on this server');
  const id = z.string().uuid().parse(req.params.id);
  const login = pendingDesktopLogin(id);
  const { url, state, codeVerifier } = createDiscordAuthURL(discord);
  bindDesktopApproval(id, state, codeVerifier);
  res.type('html').send(renderDesktopSignInPage({
    status: 'pending',
    ...getSignInBranding(),
    displayName: login.displayName,
    authorizationUrl: url.toString(),
  }));
}

export async function desktopForget(req: Request, res: Response) {
  const input = desktopForgetSchema.parse(req.body);
  if (input.reconnectToken) {
    const hash = hashToken(input.reconnectToken);
    db.transaction((tx) => {
      const credential = tx.update(basicCredentials).set({ revoked: true })
        .where(and(eq(basicCredentials.hash, hash), eq(basicCredentials.userId, req.user!.id))).returning().get();
      if (credential) {
        tx.delete(sessions).where(and(eq(sessions.userId, req.user!.id), eq(sessions.kind, 'desktop-basic'))).run();
      }
    });
  }
  await invalidateSession(req.sessionId!);
  res.status(204);
}
