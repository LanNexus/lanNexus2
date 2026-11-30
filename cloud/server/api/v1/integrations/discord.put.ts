import { createError, defineEventHandler, sendNoContent } from 'h3';
import { z } from 'zod';
import { requireCatalogAccess } from '../../../utils/catalog';
import { identityBody, requireReplica } from '../../../utils/identity';

const callback = z.string().max(2048).url().refine(value => {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
    !url.username && !url.password && !url.search && !url.hash && url.pathname === '/api/identity/discord/callback';
});
const inputSchema = z.object({
  discord: z.object({
    clientId: z.string().regex(/^\d{17,20}$/),
    clientSecret: z.string().min(1).max(512),
    redirectUri: callback,
  }).strict().nullable(),
}).strict();

export default defineEventHandler(async event => {
  const { db, pair, tokenHash } = requireReplica(event);
  requireCatalogAccess(event, 'x-cloud-catalog-authorization');
  const { discord } = await identityBody(event, inputSchema);
  db.transaction(() => {
    if (!db.query('SELECT 1 FROM replicas WHERE id = ? AND tokenHash = ?').get(pair, tokenHash)) {
      throw createError({ statusCode: 401, statusMessage: 'Invalid LAN credentials' });
    }
    db.run(`
      INSERT INTO discord_settings VALUES (1, ?, ?, ?, 1)
      ON CONFLICT(id) DO UPDATE SET clientId = excluded.clientId, clientSecret = excluded.clientSecret,
        redirectUri = excluded.redirectUri, revision = discord_settings.revision + 1
      WHERE discord_settings.clientId IS NOT excluded.clientId OR discord_settings.clientSecret IS NOT excluded.clientSecret
        OR discord_settings.redirectUri IS NOT excluded.redirectUri
    `, [discord?.clientId ?? null, discord?.clientSecret ?? null, discord?.redirectUri ?? null]);
  }).immediate();
  return sendNoContent(event);
});
