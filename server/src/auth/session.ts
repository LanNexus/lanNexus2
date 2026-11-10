import { db } from '../db/client';
import { sessions, users } from '../db/schema';
import { eq } from 'drizzle-orm';
import { generateSessionToken, hashToken } from './crypto';
import { createSessionCookie, clearSessionCookie, parseSessionCookie } from './cookie';
import type { Role } from '../shared/permissions/roles';

const SESSION_REFRESH_INTERVAL_MS = 1000 * 60 * 60 * 24 * 15; // 15 days
const SESSION_MAX_DURATION_MS = SESSION_REFRESH_INTERVAL_MS * 2; // 30 days

export interface Session {
  id: string;
  userId: number;
  expiresAt: Date;
  kind: 'web' | 'desktop-basic' | 'desktop-discord';
}

export interface SessionUser {
  id: number;
  email: string | null;
  displayName: string | null;
  role: Role;
  avatarOptions: Record<string, unknown> | null;
  themeMode: string;
}

export type SessionValidationResult =
  | { session: Session; user: SessionUser; fresh: boolean }
  | { session: null; user: null; fresh: boolean };

export async function createSession(userId: number, kind: Session['kind'] = 'web'): Promise<{ session: Session; token: string }> {
  const token = generateSessionToken();
  const sessionId = hashToken(token);
  const session: Session = {
    id: sessionId,
    userId,
    expiresAt: new Date(Date.now() + SESSION_MAX_DURATION_MS),
    kind,
  };

  await db.insert(sessions).values({
    id: session.id,
    userId: session.userId,
    expiresAt: session.expiresAt,
    kind,
  });

  return { session, token };
}

export async function validateSessionToken(token: string): Promise<SessionValidationResult> {
  const sessionId = hashToken(token);

  const result = await db
    .select({
      session: sessions,
      user: users,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.id, sessionId))
    .limit(1);

  if (result.length < 1) {
    return { session: null, user: null, fresh: false };
  }

  const { session: sessionRow, user: userRow } = result[0]!;

  if (Date.now() >= sessionRow.expiresAt.getTime()) {
    await db.delete(sessions).where(eq(sessions.id, sessionId));
    return { session: null, user: null, fresh: false };
  }

  const fresh = Date.now() >= sessionRow.expiresAt.getTime() - SESSION_REFRESH_INTERVAL_MS;
  if (fresh) {
    sessionRow.expiresAt = new Date(Date.now() + SESSION_MAX_DURATION_MS);
    await db
      .update(sessions)
      .set({ expiresAt: sessionRow.expiresAt })
      .where(eq(sessions.id, sessionId));
  }

  return {
    session: {
      id: sessionRow.id,
      userId: sessionRow.userId,
      expiresAt: sessionRow.expiresAt,
      kind: sessionRow.kind,
    },
    user: {
      id: userRow.id,
      email: userRow.email,
      displayName: userRow.displayName,
      role: userRow.role as Role,
      avatarOptions: userRow.avatarOptions as Record<string, unknown> | null,
      themeMode: userRow.themeMode,
    },
    fresh,
  };
}

export async function invalidateSession(sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export async function invalidateAllSessions(userId: number): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

export { createSessionCookie, clearSessionCookie, parseSessionCookie };
