import { createError, defineEventHandler, deleteCookie, getCookie, getHeader, setCookie, setHeader } from 'h3';
import { z } from 'zod';
import { identitySecret } from '@lannexus/cloud-identity';
import { digest, secret } from '../../utils/identity-db';
import { identityBody, identityDb } from '../../utils/identity';
import { cloudSession, setCloudSession } from '../../utils/identity-session';

const browserCookie = 'lan_cloud_share_browser';
const cookieOptions = { path: '/api/identity/share', httpOnly: true, sameSite: 'lax' as const, secure: !import.meta.dev };
const requestId = z.string().uuid();
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('begin'), requestId }).strict(),
  z.object({ action: z.literal('finish'), requestId, code: identitySecret }).strict(),
]);
const expired = () => createError({ statusCode: 410, statusMessage: 'This sign-in attempt has expired.' });

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store');
  const site = getHeader(event, 'sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') {
    throw createError({ statusCode: 403, statusMessage: 'Cross-origin account request rejected' });
  }
  const input = await identityBody(event, schema);
  const db = identityDb(event);
  if (input.action === 'begin') {
    // The relay reaches only the browser that received the matching Cloud cookie.
    const browser = secret();
    const relay = secret();
    const request = db.query<{ callback: string }, [string, string, string, number]>(`
      UPDATE lan_session_requests SET browserHash = ?, relayHash = ?
      WHERE id = ? AND expiresAt > ? AND browserHash IS NULL RETURNING callback
    `).get(digest(browser), digest(relay), input.requestId, Date.now());
    if (!request) throw expired();
    setCookie(event, browserCookie, browser, { ...cookieOptions, maxAge: 120 });
    const callback = new URL(request.callback);
    callback.searchParams.set('requestId', input.requestId);
    callback.searchParams.set('relay', relay);
    return { redirect: callback.href };
  }
  const browser = identitySecret.safeParse(getCookie(event, browserCookie));
  if (!browser.success) throw expired();
  return db.transaction(() => {
    const request = db.query<{ accountId: string; callback: string }, [string, string, string, number]>(`
      DELETE FROM lan_session_requests WHERE id = ? AND browserHash = ? AND codeHash = ? AND expiresAt > ?
      AND EXISTS (SELECT 1 FROM accounts a JOIN enrollments e ON e.accountId = a.id
        WHERE a.id = lan_session_requests.accountId AND e.replicaId = lan_session_requests.replicaId
        AND a.verifierVersion = lan_session_requests.verifierVersion AND a.disabled = 0)
      RETURNING accountId, callback
    `).get(input.requestId, digest(browser.data), digest(input.code), Date.now());
    if (!request) throw expired();
    if (!cloudSession(event, db)) setCloudSession(event, db, request.accountId);
    deleteCookie(event, browserCookie, cookieOptions);
    return { redirect: new URL('/', request.callback).href };
  }).immediate();
});
