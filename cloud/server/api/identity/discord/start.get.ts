import { createHash } from 'node:crypto';
import { createError, defineEventHandler, getCookie, getQuery, getRequestIP, sendRedirect, setCookie } from 'h3';
import { z } from 'zod';
import { identityDb } from '../../../utils/identity';
import { digest, secret } from '../../../utils/identity-db';
import { cloudSession, SESSION_COOKIE } from '../../../utils/identity-session';
import { cloudAccountUrl, cloudDiscord, discordCookieOptions, discordHeaders, discordStateCookie } from '../../../utils/discord';

const attempts = new Map<string, number>();
let resetAt = 0;

export default defineEventHandler(event => {
  discordHeaders(event);
  const query = getQuery(event);
  const lanSignIn = z.string().uuid().safeParse(query.lan_sign_in).data ?? null;
  const linking = query.link === '1';
  const allowSeparateAccount = !linking && query.separate === '1';
  const db = identityDb(event);
  const settings = cloudDiscord(db);
  if (!settings) return sendRedirect(event, cloudAccountUrl(lanSignIn, 'unavailable'));

  const account = cloudSession(event, db);
  const token = getCookie(event, SESSION_COOKIE);
  if (linking && (!account || !token)) return sendRedirect(event, cloudAccountUrl(null, 'sign_in_first'));
  if (linking && db.query('SELECT 1 FROM discord_links WHERE accountId = ?').get(account!.id)) {
    return sendRedirect(event, cloudAccountUrl(lanSignIn));
  }
  if (!linking && account) return sendRedirect(event, cloudAccountUrl(lanSignIn));

  const now = Date.now();
  if (now >= resetAt) {
    attempts.clear();
    resetAt = now + 60_000;
  }
  const ip = getRequestIP(event) ?? 'unknown';
  const count = attempts.get(ip) ?? 0;
  if (count >= 30 || attempts.size >= 512 && !count) {
    throw createError({ statusCode: 429, statusMessage: 'Too many Discord sign-in attempts' });
  }
  attempts.set(ip, count + 1);

  const state = secret();
  const verifier = secret();
  const redirect = new URL('https://discord.com/oauth2/authorize');
  redirect.search = new URLSearchParams({
    response_type: 'code',
    client_id: settings.clientId,
    redirect_uri: settings.redirectUri,
    scope: linking ? 'identify' : 'identify email',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  db.transaction(() => {
    db.run('DELETE FROM discord_oauth_requests WHERE expiresAt <= ?', [now]);
    if (db.query<{ total: number }, []>('SELECT count(*) AS total FROM discord_oauth_requests').get()!.total >= 512) {
      throw createError({ statusCode: 429, statusMessage: 'Too many pending Discord sign-ins' });
    }
    db.run(`INSERT INTO discord_oauth_requests (stateHash, verifier, expiresAt, revision, lanSignIn,
      linkAccountId, linkSessionHash, allowSeparateAccount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
      digest(state), verifier, now + 10 * 60_000, settings.revision, lanSignIn,
      linking ? account!.id : null, linking ? digest(token!) : null, Number(allowSeparateAccount),
    ]);
  }).immediate();
  setCookie(event, discordStateCookie, state, { ...discordCookieOptions, maxAge: 600 });
  return sendRedirect(event, redirect.href);
});
