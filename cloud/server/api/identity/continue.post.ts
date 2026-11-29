import { createError, defineEventHandler, getHeader, setHeader } from 'h3';
import { z } from 'zod';
import { identityBody, identityDb } from '../../utils/identity';
import { cloudSession } from '../../utils/identity-session';
import { digest, secret } from '../../utils/identity-db';

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store');
  const site = getHeader(event, 'sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') {
    throw createError({ statusCode: 403, statusMessage: 'Cross-origin account request rejected' });
  }
  const input = await identityBody(event, z.object({ requestId: z.string().uuid(), silent: z.boolean().optional() }).strict());
  const db = identityDb(event);
  const code = secret();
  const approved = db.transaction(() => {
    const account = cloudSession(event, db);
    if (!account && !input.silent) throw createError({ statusCode: 401, statusMessage: 'Sign in to Cloud first' });
    const now = Date.now();
    const request = account && db.query<{ callback: string; state: string }, [string, string, number, number, string, number, string]>(`
      UPDATE sign_in_requests SET codeHash = ?, accountId = ?, verifierVersion = ?, expiresAt = min(expiresAt, ?)
      WHERE id = ? AND expiresAt > ? AND codeHash IS NULL AND EXISTS (
        SELECT 1 FROM enrollments e WHERE e.replicaId = sign_in_requests.replicaId AND e.accountId = ?
      ) RETURNING callback, state
    `).get(digest(code), account.id, account.verifierVersion, now + 60_000, input.requestId, now, account.id);
    if (request) return { ...request, code };
    const pending = db.query<{ callback: string; state: string }, [string, number]>(`
      SELECT callback, state FROM sign_in_requests WHERE id = ? AND expiresAt > ? AND codeHash IS NULL
    `).get(input.requestId, now);
    if (pending && input.silent) {
      db.run('DELETE FROM sign_in_requests WHERE id = ?', [input.requestId]);
      return { ...pending, code: null };
    }
    if (pending) {
      throw createError({ statusCode: 403, statusMessage: 'This Cloud account cannot access this LAN. Contact your LAN administrator.' });
    }
    throw createError({ statusCode: 410, statusMessage: 'This sign-in attempt has expired. Start again from LAN Nexus.' });
  }).immediate();
  const redirect = new URL(approved.callback);
  if (approved.code) redirect.searchParams.set('code', approved.code);
  else redirect.searchParams.set('skip', '1');
  redirect.searchParams.set('state', approved.state);
  return { redirect: redirect.href };
});
