import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { basicCredentials, cloudIdentities, desktopLogins, eventMembers, gameKeys, playSessions, serverIdentity, sessions, users, oauthAccounts } from '@/db/schema';
import { generateSessionToken, hashToken } from '@/auth/crypto';
import { createSession, createSessionSync } from '@/auth/session';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '@/shared/errors';
import { serializeAuthUser, UserResource } from '@/modules/auth/auth.resource';
import type { BasicLoginInput, DesktopPollInput, DesktopStartInput } from '@/modules/auth/desktop.validation';
import { requireLocalRegistration } from '@/modules/cloud/cloud-identity.service';

export const DESKTOP_LOGIN_TTL_MS = 5 * 60_000;

export function getServerId(): string {
  db.insert(serverIdentity).values({ key: 'id', value: crypto.randomUUID() }).onConflictDoNothing().run();
  return db.select().from(serverIdentity).where(eq(serverIdentity.key, 'id')).get()!.value;
}

export async function basicLogin(input: BasicLoginInput) {
  const hash = hashToken(input.reconnectToken);
  const user = db.transaction((tx) => {
    const credential = tx.select().from(basicCredentials).where(eq(basicCredentials.hash, hash)).get();
    if (credential) {
      const account = credential.userId === null ? undefined : tx.select().from(users).where(eq(users.id, credential.userId)).get();
      if (credential.revoked || !account || account.role !== 'user' || account.email !== null || account.passwordHash !== null) {
        throw new UnauthorizedError('Basic credential revoked; sign in with a verified account');
      }
      return tx.update(users).set({
        displayName: input.displayName,
        ...(input.avatarOptions !== undefined ? { avatarOptions: input.avatarOptions } : {}),
      }).where(eq(users.id, account.id)).returning().get()!;
    }

    requireLocalRegistration();
    const account = tx.insert(users).values({
      displayName: input.displayName,
      avatarOptions: input.avatarOptions ?? null,
      role: 'user',
    }).returning().get()!;
    tx.insert(basicCredentials).values({ hash, userId: account.id }).run();
    return account;
  });
  const { token } = await createSession(user.id, 'desktop-basic');
  return { token, user: UserResource.make(user) };
}

export function startDesktopLogin(input: DesktopStartInput, browserAccount = false) {
  db.delete(desktopLogins).where(lt(desktopLogins.expiresAt, new Date())).run();
  const count = db.select({ count: sql<number>`count(*)` }).from(desktopLogins).get()!.count;
  if (count >= 1000) throw new BadRequestError('Too many pending desktop sign-ins; try again later');
  const requestId = crypto.randomUUID();
  const pollSecret = generateSessionToken();
  const expiresAt = new Date(Date.now() + DESKTOP_LOGIN_TTL_MS);
  const reconnectHash = input.reconnectToken ? hashToken(input.reconnectToken) : null;
  if (reconnectHash) {
    const credential = db.select().from(basicCredentials).where(eq(basicCredentials.hash, reconnectHash)).get();
    if (!credential || credential.revoked || credential.userId === null) throw new UnauthorizedError('Invalid basic account link credential');
  }
  db.insert(desktopLogins).values({
    id: requestId,
    pollHash: hashToken(pollSecret),
    approvalHash: browserAccount ? hashToken(generateSessionToken()) : null,
    expiresAt,
    displayName: input.displayName,
    avatarOptions: input.avatarOptions ?? null,
    reconnectHash,
  }).run();
  return { requestId, pollSecret, expiresAt, pollIntervalMs: 2000 };
}

export function pendingDesktopLogin(requestId: string) {
  const login = db.select().from(desktopLogins).where(eq(desktopLogins.id, requestId)).get();
  if (!login || login.expiresAt.getTime() <= Date.now() || login.status !== 'pending') {
    throw new BadRequestError('Desktop login expired or already completed. Return to the app and try again.');
  }
  return login;
}

export function pendingDesktopLoginByOAuthState(oauthState: string) {
  const login = db.select().from(desktopLogins).where(eq(desktopLogins.oauthState, oauthState)).get();
  if (!login || login.expiresAt.getTime() <= Date.now() || login.status !== 'pending') return null;
  return login;
}

export function bindDesktopApproval(requestId: string, oauthState: string, oauthCodeVerifier: string) {
  if (pendingDesktopLogin(requestId).approvalHash) throw new ForbiddenError('Use the LAN account sign-in page');
  db.update(desktopLogins).set({ oauthState, oauthCodeVerifier }).where(eq(desktopLogins.id, requestId)).run();
}

export function finishDesktopLogin(requestId: string, oauthState: string | null, userId: number) {
  db.transaction((tx) => {
    const login = pendingDesktopLogin(requestId);
    if (oauthState === null ? !login.approvalHash : login.approvalHash || login.oauthState !== oauthState) {
      throw new ForbiddenError('Desktop approval does not match this sign-in request');
    }
    const user = tx.select().from(users).where(eq(users.id, userId)).get();
    if (!user) throw new NotFoundError('Account no longer exists');
    if (login.reconnectHash) {
      const credential = tx.select().from(basicCredentials).where(eq(basicCredentials.hash, login.reconnectHash)).get();
      if (!credential || credential.revoked || credential.userId === null) throw new UnauthorizedError('Basic account link credential was revoked');
      const source = tx.select().from(users).where(eq(users.id, credential.userId)).get();
      if (!source || source.role !== 'user' || source.email !== null || source.passwordHash !== null
        || tx.select().from(oauthAccounts).where(eq(oauthAccounts.userId, source.id)).get()
        || tx.select().from(cloudIdentities).where(eq(cloudIdentities.userId, source.id)).get()) {
        throw new ConflictError('Only an unlinked basic player account can be merged');
      }
      if (source.id !== userId) {
        const activeGames = new Set(tx.select({ gameId: playSessions.gameId }).from(playSessions)
          .where(and(eq(playSessions.userId, userId), sql`${playSessions.endedAt} IS NULL`)).all().map((row) => row.gameId));
        const sourceActive = tx.select().from(playSessions)
          .where(and(eq(playSessions.userId, source.id), sql`${playSessions.endedAt} IS NULL`)).all();
        for (const session of sourceActive) {
          if (activeGames.has(session.gameId)) {
            tx.update(playSessions).set({ endedAt: new Date() }).where(eq(playSessions.id, session.id)).run();
          }
          activeGames.add(session.gameId);
        }
        tx.update(playSessions).set({ userId }).where(eq(playSessions.userId, source.id)).run();
        tx.update(gameKeys).set({ claimedBy: userId }).where(eq(gameKeys.claimedBy, source.id)).run();
        const memberships = tx.select().from(eventMembers).where(eq(eventMembers.userId, source.id)).all();
        for (const membership of memberships) {
          tx.insert(eventMembers).values({ eventId: membership.eventId, userId, createdAt: membership.createdAt })
            .onConflictDoNothing().run();
        }
        tx.delete(eventMembers).where(eq(eventMembers.userId, source.id)).run();
        tx.delete(sessions).where(eq(sessions.userId, source.id)).run();
        // Keep a tombstone: an old reconnect secret must never create a new account or access the verified one.
        tx.update(basicCredentials).set({ revoked: true, userId: null }).where(eq(basicCredentials.userId, source.id)).run();
        tx.delete(users).where(eq(users.id, source.id)).run();
      }
    }
    tx.update(desktopLogins).set({
      status: 'approved',
      userId,
      oauthState: null,
      oauthCodeVerifier: null,
    }).where(eq(desktopLogins.id, requestId)).run();
  });
}

function authenticatedRequest(input: DesktopPollInput) {
  const login = db.select().from(desktopLogins).where(eq(desktopLogins.id, input.requestId)).get();
  if (!login || login.pollHash !== hashToken(input.pollSecret)) throw new UnauthorizedError('Invalid desktop login request');
  return login;
}

export async function pollDesktopLogin(input: DesktopPollInput, discordEnabled: boolean) {
  const login = authenticatedRequest(input);
  if (!login.approvalHash && !discordEnabled) throw new ForbiddenError('Discord is not enabled on this server');
  if (login.expiresAt.getTime() <= Date.now()) return { status: 'expired' };
  if (login.status === 'denied') return { status: 'denied' };
  if (login.status === 'consumed') throw new ConflictError('Desktop login already redeemed');
  if (login.lastPollAt && Date.now() - login.lastPollAt.getTime() < 1500) {
    throw new BadRequestError('Poll no more than once every two seconds');
  }
  if (login.status === 'pending') {
    db.update(desktopLogins).set({ lastPollAt: new Date() }).where(eq(desktopLogins.id, login.id)).run();
    return { status: 'pending' };
  }
  const user = db.select().from(users).where(eq(users.id, login.userId!)).get();
  if (!user) throw new NotFoundError('Account no longer exists');
  return db.transaction(() => {
    const changed = db.update(desktopLogins).set({ status: 'consumed' })
      .where(and(eq(desktopLogins.id, login.id), eq(desktopLogins.status, 'approved'))).returning().get();
    if (!changed) throw new ConflictError('Desktop login already redeemed');
    const { token } = createSessionSync(user.id, login.approvalHash ? 'desktop-account' : 'desktop-discord');
    return { status: 'approved', token, user: login.approvalHash ? serializeAuthUser(user) : UserResource.make(user) };
  }, { behavior: 'immediate' });
}

export function cancelDesktopLogin(input: DesktopPollInput) {
  const login = authenticatedRequest(input);
  db.update(desktopLogins).set({ status: 'denied', oauthState: null, oauthCodeVerifier: null })
    .where(and(eq(desktopLogins.id, login.id), inArray(desktopLogins.status, ['pending', 'approved']))).run();
}

export function denyDesktopLogin(requestId: string, state: string) {
  db.update(desktopLogins).set({ status: 'denied', oauthState: null, oauthCodeVerifier: null })
    .where(and(eq(desktopLogins.id, requestId), eq(desktopLogins.oauthState, state), eq(desktopLogins.status, 'pending'))).run();
}
