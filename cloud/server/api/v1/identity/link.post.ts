import { createError, defineEventHandler } from 'h3';
import { z } from 'zod';
import { identitySecret } from '@lannexus/cloud-identity';
import { digest } from '../../../utils/identity-db';
import { identityBody, requireReplica } from '../../../utils/identity';

export default defineEventHandler(async (event) => {
  const { db, pair, tokenHash } = requireReplica(event);
  const input = await identityBody(event, z.object({ code: identitySecret, pair: z.string().uuid() }).strict());
  if (input.pair !== pair) throw createError({ statusCode: 409, statusMessage: 'LAN pairing changed' });
  const linked = db.query<{ accountId: string }, [string, string, number, string]>(`
    DELETE FROM link_codes WHERE codeHash = ? AND replicaId = ? AND expiresAt > ?
    AND EXISTS (SELECT 1 FROM replicas WHERE id = link_codes.replicaId AND tokenHash = ?)
    AND EXISTS (SELECT 1 FROM accounts WHERE id = link_codes.accountId AND disabled = 0)
    AND EXISTS (SELECT 1 FROM enrollments e
      WHERE e.replicaId = link_codes.replicaId AND e.accountId = link_codes.accountId)
    RETURNING accountId
  `).get(digest(input.code), pair, Date.now(), tokenHash);
  if (!linked) throw createError({ statusCode: 403, statusMessage: 'Invalid or expired link code for this LAN' });
  return { pair, accountId: linked.accountId };
});
