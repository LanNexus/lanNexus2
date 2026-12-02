import type { Request, Response, NextFunction } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { eq, and } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { basicCredentials, sessions } from '@/db/schema';
import { env } from '@/config';
import { hashToken } from '@/auth/crypto';
import { invalidateSession } from '@/auth/session';
import { resolveRequestSession } from '@/auth/request-session';
import { createDiscordAuthURL, getDiscordClient } from '@/modules/oauth/discord-client';
import { isDiscordConfigured } from '@/modules/integrations/integrations.service';
import { AppError, ForbiddenError, UnauthorizedError } from '@/shared/errors';
import { bindDesktopApproval, basicLogin, cancelDesktopLogin, finishDesktopLogin, getServerId, pendingDesktopLogin, pollDesktopLogin, startDesktopLogin } from '@/modules/auth/desktop.service';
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
  const path = req.path.replace(/^(\/auth\/desktop\/(?:verify|browser))\/[^/]+$/, '$1');
  const key = `${req.ip}:${path}`;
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
    desktopBrowserSignIn: true,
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
  res.status(200);
  return pollDesktopLogin(desktopPollSchema.parse(req.body), isDiscordConfigured());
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

export function desktopBrowserStart(req: Request) {
  const login = startDesktopLogin(desktopStartSchema.parse(req.body), true);
  return { ...login, verificationUrl: `${env.API_PREFIX}/auth/desktop/browser/${login.requestId}` };
}

export async function desktopBrowserApproval(req: Request, res: Response) {
  const id = z.string().uuid().parse(req.params.id);
  const login = pendingDesktopLogin(id);
  if (!login.approvalHash) throw new ForbiddenError('Use the original desktop sign-in page');
  const browser = await resolveRequestSession({ cookie: req.headers.cookie }).catch(error => {
    if (error instanceof UnauthorizedError) return null;
    throw error;
  });
  if (!browser) {
    if (req.method !== 'GET') throw new UnauthorizedError('Sign in to the LAN before approving the desktop');
    const cloud = cloudIdentityOnline() && cloudHandoffCallback();
    const target = new URL(cloud ? `${env.API_PREFIX}/auth/cloud/start` : '/login', env.FRONTEND_URL);
    target.searchParams.set('desktop', id);
    return res.redirect(303, target.href);
  }

  // Bind the form to both this desktop request and the current browser session.
  const proof = createHmac('sha256', browser.token).update(login.approvalHash).digest('hex');
  if (req.method === 'GET') {
    return res.type('html').send(renderDesktopSignInPage({
      status: 'confirm',
      ...getSignInBranding(),
      displayName: login.displayName,
      accountName: browser.user.email ?? browser.user.displayName ?? 'LAN account',
      proof,
    }));
  }
  const submitted = z.string().regex(/^[a-f0-9]{64}$/).safeParse(req.body?.proof);
  if (!submitted.success || !timingSafeEqual(Buffer.from(proof), Buffer.from(submitted.data))) {
    throw new ForbiddenError('Desktop approval could not be verified');
  }
  finishDesktopLogin(id, null, browser.user.id);
  res.type('html').send(renderDesktopSignInPage({ status: 'approved', ...getSignInBranding() }));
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
