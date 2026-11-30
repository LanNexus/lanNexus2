import { createError, defineEventHandler, deleteCookie, getCookie, getHeader, getRequestIP, getRouterParam, setHeader } from 'h3';
import { z } from 'zod';
import { credentialsSchema, displayNameSchema, emailSchema, identityFields, passwordSchema, profileSchema } from '@lannexus/cloud-identity';
import { clearCloudSessions, digest, hashPassword, MAX_CLOUD_ACCOUNTS, secret, type CloudAccount } from '../../utils/identity-db';
import { identityBody, identityDb, withPasswordSlot } from '../../utils/identity';
import { publicCloudAccount, requireCloudSession, SESSION_COOKIE, setCloudSession } from '../../utils/identity-session';

const attempts = new Map<string, number>();
let resetAt = 0;
let attemptsTotal = 0;
function rateLimit(ip: string) {
  if (Date.now() >= resetAt) {
    attempts.clear();
    attemptsTotal = 0;
    resetAt = Date.now() + 60_000;
  }
  const count = (attempts.get(ip) ?? 0) + 1;
  if (count > 30 || attemptsTotal >= 300) {
    throw createError({ statusCode: 429, statusMessage: 'Too many account requests; try again in a minute' });
  }
  attempts.set(ip, count);
  attemptsTotal++;
}

const invalidCredentials = () => createError({ statusCode: 401, statusMessage: 'Invalid username or password' });
const taken = () => createError({ statusCode: 409, statusMessage: 'Username is already taken' });

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store');
  const site = getHeader(event, 'sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') {
    throw createError({ statusCode: 403, statusMessage: 'Cross-origin account request rejected' });
  }
  const db = identityDb(event);
  const action = getRouterParam(event, 'action');
  const byUsername = db.query<CloudAccount, [string]>('SELECT * FROM accounts WHERE username = ?');
  if (action === 'register') {
    rateLimit(getRequestIP(event) ?? 'unknown');
    const input = await identityBody(event, credentialsSchema.extend({
      password: passwordSchema,
      displayName: displayNameSchema,
      email: emailSchema.refine(email => email.length > 0),
    }).strict());
    const verifier = await withPasswordSlot(() => hashPassword(input.password));
    return db.transaction(() => {
      if (byUsername.get(input.username)) throw taken();
      if (db.query<{ total: number }, []>('SELECT count(*) AS total FROM accounts').get()!.total >= MAX_CLOUD_ACCOUNTS) {
        throw createError({ statusCode: 409, statusMessage: 'Cloud account limit reached' });
      }
      db.run('INSERT INTO accounts (id, username, displayName, email, verifier) VALUES (?, ?, ?, ?, ?)',
        [crypto.randomUUID(), input.username, input.displayName, input.email, verifier]);
      const account = byUsername.get(input.username)!;
      setCloudSession(event, db, account.id);
      return publicCloudAccount(db, account);
    }).immediate();
  }
  if (action === 'login') {
    rateLimit(getRequestIP(event) ?? 'unknown');
    const input = await identityBody(event, credentialsSchema.strict());
    const account = byUsername.get(input.username);
    if (!account || account.disabled || account.discordPasswordPending ||
      !await withPasswordSlot(() => Bun.password.verify(input.password, account.verifier))) throw invalidCredentials();
    return db.transaction(() => {
      const current = byUsername.get(input.username);
      if (current?.id !== account.id || current.disabled || current.verifierVersion !== account.verifierVersion) {
        throw invalidCredentials();
      }
      setCloudSession(event, db, current.id);
      return publicCloudAccount(db, current);
    }).immediate();
  }
  if (action === 'logout') {
    await identityBody(event, z.object({}).strict());
    const token = getCookie(event, SESSION_COOKIE);
    if (token) db.run('DELETE FROM sessions WHERE tokenHash = ?', [digest(token)]);
    deleteCookie(event, SESSION_COOKIE, { path: '/' });
    return { user: null };
  }
  if (action === 'discord-unlink') {
    await identityBody(event, z.object({}).strict());
    const account = requireCloudSession(event, db);
    db.transaction(() => {
      if (account.discordPasswordPending) {
        throw createError({ statusCode: 409, statusMessage: 'Set a Cloud password before disconnecting Discord' });
      }
      db.run('DELETE FROM discord_links WHERE accountId = ?', [account.id]);
      db.run('DELETE FROM discord_oauth_requests WHERE linkAccountId = ?', [account.id]);
    }).immediate();
    return { unlinked: true };
  }
  if (action === 'profile') {
    const input = await identityBody(event, profileSchema, 12 * 1024);
    return db.transaction(() => {
      const account = requireCloudSession(event, db);
      const username = input.username ?? account.username;
      if (username !== account.username && byUsername.get(username)) throw taken();
      for (const field of identityFields) {
        if (field === 'verifier') continue;
        const value = input[field];
        if (value === undefined || value === account[field]) continue;
        db.run(`UPDATE accounts SET ${field} = ?, ${field}Version = ${field}Version + 1 WHERE id = ?`, [value, account.id]);
      }
      return publicCloudAccount(db, byUsername.get(username)!);
    }).immediate();
  }
  if (action === 'password' || action === 'link-code') {
    rateLimit(getRequestIP(event) ?? 'unknown');
    const schema = z.object({ currentPassword: z.string().min(1).max(128) });
    const input = action === 'password'
      ? await identityBody(event, schema.extend({ newPassword: passwordSchema }).strict())
      : await identityBody(event, schema.extend({ replicaId: z.string().uuid() }).strict());
    const account = requireCloudSession(event, db);
    const verifier = await withPasswordSlot(async () => {
      if (!await Bun.password.verify(input.currentPassword, account.verifier)) throw invalidCredentials();
      return 'newPassword' in input ? hashPassword(input.newPassword) : null;
    });
    return db.transaction(() => {
      const current = requireCloudSession(event, db);
      if (current.id !== account.id || current.verifierVersion !== account.verifierVersion) throw invalidCredentials();
      if (verifier) {
        db.run('UPDATE accounts SET verifier = ?, verifierVersion = verifierVersion + 1 WHERE id = ?', [verifier, current.id]);
        clearCloudSessions(db, current.id);
        setCloudSession(event, db, current.id);
        return { changed: true };
      }
      if (!('replicaId' in input) || !db.query('SELECT 1 FROM enrollments WHERE replicaId = ? AND accountId = ?').get(input.replicaId, current.id)) {
        throw createError({ statusCode: 403, statusMessage: 'Could not generate a link code for this LAN' });
      }
      const code = secret();
      db.run('DELETE FROM link_codes WHERE accountId = ? OR expiresAt <= ?', [current.id, Date.now()]);
      db.run('INSERT INTO link_codes VALUES (?, ?, ?, ?)', [digest(code), current.id, input.replicaId, Date.now() + 5 * 60_000]);
      return { code };
    }).immediate();
  }
  if (action === 'set-password') {
    rateLimit(getRequestIP(event) ?? 'unknown');
    const { newPassword } = await identityBody(event, z.object({ newPassword: passwordSchema }).strict());
    const account = requireCloudSession(event, db);
    const alreadySet = () => createError({ statusCode: 409, statusMessage: 'This account already has a password' });
    if (!account.discordPasswordPending) throw alreadySet();
    const verifier = await withPasswordSlot(() => hashPassword(newPassword));
    return db.transaction(() => {
      const current = requireCloudSession(event, db);
      if (current.id !== account.id || current.verifierVersion !== account.verifierVersion || !current.discordPasswordPending) {
        throw alreadySet();
      }
      db.run(`UPDATE accounts SET verifier = ?, verifierVersion = verifierVersion + 1, discordPasswordPending = 0 WHERE id = ?`,
        [verifier, current.id]);
      clearCloudSessions(db, current.id);
      setCloudSession(event, db, current.id);
      return { changed: true };
    }).immediate();
  }
  throw createError({ statusCode: 404, statusMessage: 'Unknown account action' });
});
