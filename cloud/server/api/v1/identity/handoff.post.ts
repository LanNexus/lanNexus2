import { createError, defineEventHandler } from 'h3';
import { z } from 'zod';
import { identitySecret } from '@lannexus/cloud-identity';
import { digest, secret } from '../../../utils/identity-db';
import { identityBody, requireReplica } from '../../../utils/identity';

const callbackUrl = (suffix: string) => z.string().max(2048).url().refine((value) => {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
    !url.username && !url.password && !url.search && !url.hash && url.pathname.endsWith(suffix);
});
const pairId = z.string().uuid();
const schema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('start'), pair: pairId, callback: callbackUrl('/auth/cloud/callback'), state: identitySecret, challenge: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
  z.object({ action: z.literal('redeem'), pair: pairId, code: identitySecret, verifier: identitySecret }).strict(),
  z.object({ action: z.literal('share-start'), pair: pairId, callback: callbackUrl('/auth/cloud/share/approve') }).strict(),
  z.object({
    action: z.literal('share-approve'), pair: pairId, requestId: pairId, relay: identitySecret,
    accountId: pairId, verifierVersion: z.number().int().nonnegative().safe(),
  }).strict(),
]);

export default defineEventHandler(async (event) => {
  const { db, pair, tokenHash } = requireReplica(event);
  const input = await identityBody(event, schema);
  if (input.pair !== pair) throw createError({ statusCode: 409, statusMessage: 'LAN pairing changed' });
  return db.transaction(() => {
    if (!db.query('SELECT 1 FROM replicas WHERE id = ? AND tokenHash = ?').get(pair, tokenHash)) {
      throw createError({ statusCode: 401, statusMessage: 'Invalid LAN credentials' });
    }
    const now = Date.now();
    if (input.action === 'share-start') {
      db.run('DELETE FROM lan_session_requests WHERE expiresAt <= ?', [now]);
      const count = db.query<{ total: number }, [string]>('SELECT count(*) AS total FROM lan_session_requests WHERE replicaId = ?').get(pair)!.total;
      if (count >= 300) throw createError({ statusCode: 429, statusMessage: 'Too many pending sign-ins' });
      const requestId = crypto.randomUUID();
      db.run('INSERT INTO lan_session_requests (id, replicaId, callback, expiresAt) VALUES (?, ?, ?, ?)',
        [requestId, pair, input.callback, now + 2 * 60_000]);
      return { pair, requestId };
    }
    if (input.action === 'share-approve') {
      const code = secret();
      const approved = db.run(`
        UPDATE lan_session_requests SET codeHash = ?, accountId = ?, verifierVersion = ?, expiresAt = min(expiresAt, ?)
        WHERE id = ? AND replicaId = ? AND relayHash = ? AND expiresAt > ? AND codeHash IS NULL
          AND EXISTS (SELECT 1 FROM accounts a JOIN enrollments e ON e.accountId = a.id
            WHERE a.id = ? AND e.replicaId = ? AND a.verifierVersion = ? AND a.disabled = 0)
      `, [digest(code), input.accountId, input.verifierVersion, now + 60_000,
        input.requestId, pair, digest(input.relay), now, input.accountId, pair, input.verifierVersion]);
      if (!approved.changes) throw createError({ statusCode: 403, statusMessage: 'LAN sign-in has expired or is unavailable' });
      return { pair, code };
    }
    if (input.action === 'start') {
      db.run('DELETE FROM sign_in_requests WHERE expiresAt <= ?', [now]);
      const count = db.query<{ total: number }, [string]>('SELECT count(*) AS total FROM sign_in_requests WHERE replicaId = ?').get(pair)!.total;
      if (count >= 300) throw createError({ statusCode: 429, statusMessage: 'Too many pending sign-ins' });
      const requestId = crypto.randomUUID();
      db.run('INSERT INTO sign_in_requests (id, replicaId, callback, state, challenge, expiresAt) VALUES (?, ?, ?, ?, ?, ?)',
        [requestId, pair, input.callback, input.state, input.challenge, now + 10 * 60_000]);
      return { pair, requestId };
    }
    const redeemed = db.query<{ accountId: string; verifierVersion: number }, [string, string, string, number]>(`
      DELETE FROM sign_in_requests WHERE replicaId = ? AND codeHash = ? AND challenge = ? AND expiresAt > ?
      AND EXISTS (SELECT 1 FROM accounts a JOIN enrollments e ON e.accountId = a.id
        WHERE a.id = sign_in_requests.accountId AND e.replicaId = sign_in_requests.replicaId
        AND a.verifierVersion = sign_in_requests.verifierVersion AND a.disabled = 0)
      RETURNING accountId, verifierVersion
    `).get(pair, digest(input.code), digest(input.verifier), now);
    if (!redeemed) throw createError({ statusCode: 403, statusMessage: 'Cloud sign-in has expired or is unavailable' });
    return { pair, ...redeemed };
  }).immediate();
});
