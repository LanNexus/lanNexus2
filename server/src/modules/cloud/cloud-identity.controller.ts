import type { Request, Response } from 'express';
import { and, eq, gt, isNotNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { createHash, randomBytes } from 'node:crypto';
import { db } from '@/db/client';
import type { CloudIdentity } from '@/db/schema/cloud-identity';
import { env } from '@/config';
import { basicCredentials, cloudIdentities, sessions, users } from '@/db/schema';
import { createSessionSync, createSessionCookie } from '@/auth/session';
import { verifyPassword } from '@/auth/crypto';
import { resolveRequestSession } from '@/auth/request-session';
import { AppError, BadRequestError, ConflictError, ForbiddenError, UnauthorizedError } from '@/shared/errors';
import { credentialsSchema, identityPasswordOptions, identitySecret, profileSchema } from '@lannexus/cloud-identity';
import { serializeAuthUser } from '@/modules/auth/auth.resource';
import {
  cloudHandoff, cloudHandoffCallback, cloudIdentityOnline, effectiveIdentityValue, identityEnabled, identityForUser, mirroredCloudProfile,
  publicIdentity, queueIdentityEdits, redeemCloudLink, seedCloudProfile, syncCloudIdentity,
} from './cloud-identity.service';

function requireWeb(req: Request) {
  if (req.sessionKind !== 'web') throw new ForbiddenError('A web account session is required');
}

export function requireJson(req: Request, res: Response, next: (error?: unknown) => void) {
  res.setHeader('Cache-Control', 'no-store');
  next(req.is('application/json') ? undefined : new BadRequestError('Expected application/json'));
}

class PasswordRateLimitError extends AppError {
  readonly statusCode = 429;
  readonly code = 'RATE_LIMITED';
}

let passwordOperations = 0;
async function withPasswordSlot<T>(operation: () => Promise<T>) {
  if (passwordOperations >= 4) throw new PasswordRateLimitError('Too many shared account requests');
  passwordOperations++;
  try {
    return await operation();
  } finally {
    passwordOperations--;
  }
}

const invalid = () => new UnauthorizedError('Invalid username or password');

function createCloudLanSession(accountId: string, authorized: (row: CloudIdentity) => boolean) {
  return db.transaction(tx => {
    const latest = tx.select().from(cloudIdentities).where(eq(cloudIdentities.id, accountId)).get();
    if (!latest?.account || !authorized(latest)) throw invalid();
    const user = latest.userId === null
      ? tx.insert(users).values({ ...mirroredCloudProfile(latest), role: 'user' }).returning().get()
      : tx.select().from(users).where(eq(users.id, latest.userId)).get()!;
    if (latest.userId === null) tx.update(cloudIdentities).set({ userId: user.id }).where(eq(cloudIdentities.id, accountId)).run();
    return { ...createSessionSync(user.id), user };
  }, { behavior: 'immediate' });
}

export async function cloudLogin(req: Request, res: Response) {
  if (!identityEnabled()) throw new ForbiddenError('Cloud sign-in is not enabled');
  const { username, password } = req.body as z.infer<typeof credentialsSchema>;
  const rows = db.select().from(cloudIdentities).where(eq(cloudIdentities.username, username)).limit(2).all();
  const row = rows[0];
  const hash = row && effectiveIdentityValue(row, 'verifier');
  if (rows.length !== 1 || !row || !hash || !await withPasswordSlot(() => verifyPassword(password, hash))) throw invalid();
  const { token, user } = createCloudLanSession(row.id,
    latest => latest.username === username && effectiveIdentityValue(latest, 'verifier') === hash);
  res.status(200).setHeader('Set-Cookie', createSessionCookie(token));
  return serializeAuthUser(user);
}

const handoffCookie = 'lan_cloud_sign_in';
const desktopRequestId = z.string().uuid().optional();
const handoffState = z.object({
  state: identitySecret,
  verifier: identitySecret,
  landing: z.literal('home').optional(),
  desktop: desktopRequestId,
});

function handoffHeaders(res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function handoffCookieOptions(callback: URL | null) {
  return { httpOnly: true, sameSite: 'lax' as const, secure: callback?.protocol === 'https:', path: `${env.API_PREFIX}/auth/cloud/callback` };
}

function handoffFailure(res: Response, landing?: 'home', desktop?: string) {
  const target = new URL(landing === 'home' ? '/' : '/login', env.FRONTEND_URL);
  target.searchParams.set(landing === 'home' ? 'cloud_checked' : 'cloud_error', '1');
  if (desktop) target.searchParams.set('desktop', desktop);
  res.redirect(303, target.href);
}

export async function startCloudLogin(req: Request, res: Response) {
  handoffHeaders(res);
  const callback = cloudHandoffCallback();
  const desktop = desktopRequestId.parse(req.query.desktop);
  const silent = !desktop && req.query.silent === '1';
  const landing = silent && req.query.landing === 'home' ? 'home' : undefined;
  if (!identityEnabled() || !callback) return handoffFailure(res, landing, desktop);
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('hex');
  try {
    const result = await cloudHandoff({ action: 'start', callback: callback.href, state, challenge });
    const requestId = z.string().uuid().parse(result.requestId);
    const next = new URL('/account', env.CLOUD_IDENTITY_URL!);
    next.searchParams.set('lan_sign_in', requestId);
    if (silent) next.searchParams.set('lan_prompt', 'none');
    res.cookie(handoffCookie, Buffer.from(JSON.stringify({ state, verifier, landing, desktop })).toString('base64url'), {
      ...handoffCookieOptions(callback), maxAge: 10 * 60_000,
    });
    res.redirect(303, next.href);
  } catch {
    handoffFailure(res, landing, desktop);
  }
}

export async function finishCloudLogin(req: Request, res: Response) {
  handoffHeaders(res);
  res.clearCookie(handoffCookie, handoffCookieOptions(cloudHandoffCallback()));
  let landing: 'home' | undefined;
  let desktop: string | undefined;
  try {
    const packed = req.headers.cookie?.match(/(?:^|;\s*)lan_cloud_sign_in=([A-Za-z0-9_-]{1,300})(?:;|$)/)?.[1];
    if (!packed) return handoffFailure(res);
    const saved = handoffState.parse(JSON.parse(Buffer.from(packed, 'base64url').toString('utf8')));
    if (req.query.state !== saved.state) return handoffFailure(res);
    landing = saved.landing;
    desktop = saved.desktop;
    if (req.query.skip === '1') {
      if (desktop) return handoffFailure(res, undefined, desktop);
      return res.redirect(303, new URL(landing === 'home' ? '/?cloud_checked=1' : '/login?cloud_checked=1', env.FRONTEND_URL).href);
    }
    const code = identitySecret.parse(req.query.code);
    const result = await cloudHandoff({ action: 'redeem', code, verifier: saved.verifier });
    const { accountId, verifierVersion } = z.object({
      accountId: z.string().uuid(), verifierVersion: z.number().int().nonnegative(),
    }).parse(result);
    await syncCloudIdentity();
    const { token } = createCloudLanSession(accountId, row => row.account?.verifierVersion === verifierVersion &&
      effectiveIdentityValue(row, 'verifier') === row.account.verifier);
    res.append('Set-Cookie', createSessionCookie(token));
    const target = desktop ? `${env.API_PREFIX}/auth/desktop/browser/${desktop}` : '/';
    res.redirect(303, new URL(target, env.FRONTEND_URL).href);
  } catch {
    handoffFailure(res, landing, desktop);
  }
}

async function sharedLanIdentity(req: Request) {
  const { session, user, bearer } = await resolveRequestSession(req.headers);
  if (bearer || session.kind !== 'web') throw invalid();
  const row = identityForUser(user.id);
  if (!row?.account || effectiveIdentityValue(row, 'verifier') !== row.account.verifier) throw invalid();
  return { accountId: row.id, verifierVersion: row.account.verifierVersion };
}

export async function startCloudSessionShare(req: Request, res: Response) {
  handoffHeaders(res);
  const callback = cloudHandoffCallback();
  try {
    if (!callback || !identityEnabled() || !cloudIdentityOnline()) throw invalid();
    await sharedLanIdentity(req);
    const approve = new URL(`${env.API_PREFIX}/auth/cloud/share/approve`, callback.origin);
    const result = await cloudHandoff({ action: 'share-start', callback: approve.href });
    const next = new URL('/account', env.CLOUD_IDENTITY_URL!);
    next.searchParams.set('lan_share', z.string().uuid().parse(result.requestId));
    res.redirect(303, next.href);
  } catch {
    res.redirect(303, new URL('/', env.FRONTEND_URL).href);
  }
}

export async function approveCloudSessionShare(req: Request, res: Response) {
  handoffHeaders(res);
  try {
    const query = z.object({ requestId: z.string().uuid(), relay: identitySecret }).parse(req.query);
    const identity = await sharedLanIdentity(req);
    const result = await cloudHandoff({ action: 'share-approve', ...query, ...identity });
    const next = new URL('/account', env.CLOUD_IDENTITY_URL!);
    next.searchParams.set('lan_share', query.requestId);
    next.searchParams.set('lan_proof', identitySecret.parse(result.code));
    res.redirect(303, next.href);
  } catch {
    res.redirect(303, new URL('/', env.FRONTEND_URL).href);
  }
}

export async function getCloudProfile(req: Request, res: Response) {
  requireWeb(req);
  res.setHeader('Cache-Control', 'no-store');
  return { profile: publicIdentity(identityForUser(req.user!.id)) };
}

export async function updateCloudProfile(req: Request) {
  requireWeb(req);
  const userId = req.user!.id;
  queueIdentityEdits(userId, req.body as z.infer<typeof profileSchema>, req.sessionId!);
  return { profile: publicIdentity(identityForUser(userId)) };
}

export async function updateCloudPassword(req: Request, res: Response, current: string, next: string) {
  requireWeb(req);
  const userId = req.user!.id;
  const row = identityForUser(userId);
  const hash = row && effectiveIdentityValue(row, 'verifier');
  if (!hash || !current) throw new UnauthorizedError('Current password is incorrect');
  const verifier = await withPasswordSlot(async () => {
    if (!await verifyPassword(current, hash)) throw new UnauthorizedError('Current password is incorrect');
    return Bun.password.hash(next, identityPasswordOptions);
  });
  queueIdentityEdits(userId, { verifier }, req.sessionId!, hash);
  res.status(204);
}

export async function linkCloudProfile(req: Request, res: Response) {
  requireWeb(req);
  const userId = req.user!.id;
  if (identityForUser(userId)) throw new ConflictError('This local account is already linked');
  const { code } = req.body as { code: string };
  const accountId = await redeemCloudLink(code);
  const { token, user } = db.transaction(tx => {
    if (!tx.select({ id: sessions.id }).from(sessions).where(and(
      eq(sessions.id, req.sessionId!), eq(sessions.userId, userId), gt(sessions.expiresAt, new Date()),
    )).get()) {
      throw new UnauthorizedError('Sign in again to link your Cloud account');
    }
    if (identityForUser(userId)) throw new ConflictError('This local account is already linked');
    const row = tx.select().from(cloudIdentities).where(eq(cloudIdentities.id, accountId)).get();
    if (!row?.account) throw new ConflictError('This Cloud account has not synced to this LAN');
    if (row.userId !== null) throw new ConflictError('This Cloud account already has a local account');
    const local = tx.select().from(users).where(eq(users.id, userId)).get()!;
    if (local.role === 'admin' && !tx.select({ id: users.id }).from(users)
      .where(and(ne(users.id, userId), eq(users.role, 'admin'), isNotNull(users.passwordHash), isNotNull(users.email))).get()) {
      throw new ConflictError('Create a separate local recovery administrator before linking this administrator');
    }
    const seeded = { ...seedCloudProfile(local, row.account), ...row.pending };
    const pending = Object.keys(seeded).length ? seeded : null;
    tx.update(cloudIdentities).set({ userId, pending }).where(eq(cloudIdentities.id, accountId)).run();
    const user = tx.update(users).set({ passwordHash: null, ...mirroredCloudProfile({ ...row, pending }) })
      .where(eq(users.id, userId)).returning().get()!;
    tx.update(basicCredentials).set({ revoked: true }).where(eq(basicCredentials.userId, userId)).run();
    tx.delete(sessions).where(eq(sessions.userId, userId)).run();
    return { ...createSessionSync(userId), user };
  }, { behavior: 'immediate' });
  void syncCloudIdentity().catch(() => undefined);
  res.status(200).setHeader('Set-Cookie', createSessionCookie(token));
  return { user: serializeAuthUser(user), profile: publicIdentity(identityForUser(userId)) };
}
