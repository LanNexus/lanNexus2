import { createError, getCookie, setCookie, type H3Event } from 'h3';
import type { Database } from 'bun:sqlite';
import { digest, secret, type CloudAccount } from './identity-db';

export const SESSION_COOKIE = 'lan_cloud_session';
const sessionSeconds = 30 * 24 * 60 * 60;

export function cloudSession(event: H3Event, db: Database) {
  const token = getCookie(event, SESSION_COOKIE);
  return token ? db.query<CloudAccount, [string, number]>(`
    SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.accountId
    WHERE s.tokenHash = ? AND s.expiresAt > ? AND a.disabled = 0
  `).get(digest(token), Date.now()) : null;
}

export function requireCloudSession(event: H3Event, db: Database) {
  const account = cloudSession(event, db);
  if (!account) throw createError({ statusCode: 401, statusMessage: 'Sign in to Cloud first' });
  return account;
}

export function publicCloudAccount(db: Database, { id, username, displayName, email, avatar, themeMode, discordPasswordPending }: CloudAccount) {
  const replicas = db.query<{ id: string; name: string }, [string]>(`
    SELECT r.id, r.name FROM replicas r JOIN enrollments e ON r.id = e.replicaId
    WHERE e.accountId = ? ORDER BY r.name
  `).all(id);
  const discordLinked = Boolean(db.query('SELECT 1 FROM discord_links WHERE accountId = ?').get(id));
  return {
    username, displayName, email, avatarOptions: avatar ? JSON.parse(avatar) as Record<string, unknown> : null,
    themeMode, replicas, discordLinked, hasPassword: !discordPasswordPending,
  };
}

export function setCloudSession(event: H3Event, db: Database, id: string) {
  const token = secret();
  const oldToken = getCookie(event, SESSION_COOKIE);
  if (oldToken) db.run('DELETE FROM sessions WHERE tokenHash = ?', [digest(oldToken)]);
  db.run('DELETE FROM sessions WHERE expiresAt <= ?', [Date.now()]);
  db.run('INSERT INTO sessions VALUES (?, ?, ?)', [digest(token), id, Date.now() + sessionSeconds * 1000]);
  setCookie(event, SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: !import.meta.dev, path: '/', maxAge: sessionSeconds,
  });
}
