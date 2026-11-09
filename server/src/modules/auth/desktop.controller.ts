import type { Request, Response, NextFunction } from 'express';
import { eq, and } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { basicCredentials, desktopLogins, sessions } from '@/db/schema';
import { discordOAuthEnabled, env } from '@/config';
import { generateSessionToken, hashToken } from '@/auth/crypto';
import { createOAuthStateCookie } from '@/auth/oauth-state';
import { invalidateSession } from '@/auth/session';
import { createDiscordAuthURL } from '@/modules/oauth/discord-client';
import { AppError, BadRequestError, ForbiddenError } from '@/shared/errors';
import { bindDesktopApproval, basicLogin, cancelDesktopLogin, getServerId, pendingDesktopLogin, pollDesktopLogin, startDesktopLogin } from '@/modules/auth/desktop.service';
import { basicLoginSchema, desktopStartSchema, desktopPollSchema, desktopApprovalSchema, desktopForgetSchema } from '@/modules/auth/desktop.validation';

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
  return { serverId: getServerId(), serverName: env.SERVER_NAME, mode: discordOAuthEnabled ? 'discord' : 'basic', protocolVersion: 1 };
}

export async function desktopBasic(req: Request) {
  if (discordOAuthEnabled) throw new ForbiddenError('This server requires Discord sign-in');
  return basicLogin(basicLoginSchema.parse(req.body));
}

export async function desktopStart(req: Request) {
  if (!discordOAuthEnabled) throw new ForbiddenError('Discord is not enabled on this server');
  const callback = new URL(env.DISCORD_REDIRECT_URI);
  if (callback.hostname.toLowerCase() !== req.hostname.toLowerCase()) {
    throw new BadRequestError(`Discord sign-in requires connecting through ${callback.origin}; ask the LAN host to check DISCORD_REDIRECT_URI`);
  }
  const login = startDesktopLogin(desktopStartSchema.parse(req.body));
  // Return a relative URL so the desktop uses its selected, trusted server origin.
  return { ...login, verificationUrl: `${env.API_PREFIX}/auth/desktop/verify/${login.requestId}` };
}

export async function desktopPoll(req: Request, res: Response) {
  if (!discordOAuthEnabled) throw new ForbiddenError('Discord is not enabled on this server');
  res.status(200);
  return pollDesktopLogin(desktopPollSchema.parse(req.body));
}

export async function desktopCancel(req: Request, res: Response) {
  cancelDesktopLogin(desktopPollSchema.parse(req.body));
  res.status(204);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

export async function desktopVerify(req: Request, res: Response) {
  if (!discordOAuthEnabled) throw new ForbiddenError('Discord is not enabled on this server');
  const id = z.string().uuid().parse(req.params.id);
  const login = pendingDesktopLogin(id);
  const csrf = generateSessionToken();
  db.update(desktopLogins).set({ approvalHash: hashToken(csrf) }).where(eq(desktopLogins.id, id)).run();
  res.setHeader('Set-Cookie', `desktop_approval=${csrf}; HttpOnly; SameSite=Lax; Path=/; Max-Age=300; ${env.NODE_ENV === 'production' ? 'Secure;' : ''}`);
  res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>LAN Nexus desktop sign-in</title>
<h1>Sign in to ${escapeHtml(env.SERVER_NAME)}</h1>
<p>Authorize the desktop profile <strong>${escapeHtml(login.displayName)}</strong> to use your server account and its permissions.</p>
<p>Only continue if you just started this sign-in from your own LAN Nexus desktop. Your Discord password is never shared with LAN Nexus.</p>
<form method="post" action="${escapeHtml(env.API_PREFIX)}/auth/desktop/approve">
<input type="hidden" name="requestId" value="${id}"><input type="hidden" name="csrf" value="${csrf}">
<button type="submit">Continue with Discord</button></form>
<p>To cancel, close this tab and cancel in the desktop app.</p></html>`);
}

export async function desktopApprove(req: Request, res: Response) {
  if (!discordOAuthEnabled) throw new ForbiddenError('Discord is not enabled on this server');
  const input = desktopApprovalSchema.parse(req.body);
  const cookie = /(?:^|;\s*)desktop_approval=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (cookie !== input.csrf) throw new ForbiddenError('Desktop approval must come from the same browser');
  const { url, state, codeVerifier } = createDiscordAuthURL();
  bindDesktopApproval(input.requestId, input.csrf, state);
  res.setHeader('Set-Cookie', [
    createOAuthStateCookie(state, codeVerifier, input.requestId),
    'desktop_approval=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
  ]);
  res.redirect(url.toString());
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
