import { defineEventHandler, deleteCookie, getCookie, getQuery, sendRedirect } from 'h3';
import { z } from 'zod';
import { identitySecret } from '@lannexus/cloud-identity';
import { identityDb } from '../../../utils/identity';
import { digest } from '../../../utils/identity-db';
import { SESSION_COOKIE, setCloudSession } from '../../../utils/identity-session';
import { cloudAccountUrl, cloudDiscord, discordCookieOptions, discordHeaders, discordStateCookie } from '../../../utils/discord';

interface DiscordRequest {
  verifier: string;
  revision: number;
  lanSignIn: string | null;
  linkAccountId: string | null;
  linkSessionHash: string | null;
}

export default defineEventHandler(async event => {
  discordHeaders(event);
  const query = getQuery(event);
  const state = identitySecret.safeParse(query.state);
  if (!state.success || getCookie(event, discordStateCookie) !== state.data) {
    return sendRedirect(event, cloudAccountUrl(null, 'expired'));
  }
  deleteCookie(event, discordStateCookie, discordCookieOptions);
  const db = identityDb(event);
  const request = db.query<DiscordRequest, [string, number]>(`
    DELETE FROM discord_oauth_requests WHERE stateHash = ? AND expiresAt > ? RETURNING *
  `).get(digest(state.data), Date.now());
  if (!request) return sendRedirect(event, cloudAccountUrl(null, 'expired'));
  const back = (error?: string) => sendRedirect(event, cloudAccountUrl(request.lanSignIn, error, true));
  const code = z.string().min(1).max(512).safeParse(query.code);
  if (query.error || !code.success) return back('cancelled');
  const settings = cloudDiscord(db);
  if (settings?.revision !== request.revision) return back('expired');

  let discordId: string;
  try {
    const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${settings.clientId}:${settings.clientSecret}`).toString('base64')}` },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code: code.data, redirect_uri: settings.redirectUri,
        code_verifier: request.verifier,
      }),
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!tokenResponse.ok) {
      await tokenResponse.body?.cancel();
      return back('failed');
    }
    const { access_token } = z.object({ access_token: z.string().min(1) }).parse(await tokenResponse.json());
    const response = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${access_token}` },
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return back('failed');
    }
    discordId = z.object({ id: z.string().regex(/^\d{17,20}$/) }).parse(await response.json()).id;
  } catch {
    // Provider failures can contain secrets or codes; do not log or forward them.
    return back('failed');
  }

  const error = db.transaction(() => {
    if (cloudDiscord(db)?.revision !== request.revision) return 'expired';
    const linked = db.query<{ accountId: string }, [string]>('SELECT accountId FROM discord_links WHERE discordId = ?').get(discordId);
    if (request.linkAccountId) {
      // The cross-site callback does not receive the Strict Cloud session cookie.
      // The one-use browser state binds this callback to the initiating session.
      const browserToken = getCookie(event, SESSION_COOKIE);
      if (browserToken && digest(browserToken) !== request.linkSessionHash) return 'sign_in_first';
      const signedIn = db.query(`
        SELECT 1 FROM sessions s JOIN accounts a ON a.id = s.accountId
        WHERE s.tokenHash = ? AND s.accountId = ? AND s.expiresAt > ? AND a.disabled = 0
      `).get(request.linkSessionHash, request.linkAccountId, Date.now());
      if (!signedIn) return 'sign_in_first';
      if (linked) return linked.accountId === request.linkAccountId ? undefined : 'already_linked';
      if (db.query('SELECT 1 FROM discord_links WHERE accountId = ?').get(request.linkAccountId)) return 'already_linked';
      db.run('INSERT INTO discord_links VALUES (?, ?)', [discordId, request.linkAccountId]);
      return;
    }
    if (!linked) return 'not_linked';
    if (!db.query('SELECT 1 FROM accounts WHERE id = ? AND disabled = 0').get(linked.accountId)) return 'unavailable';
    setCloudSession(event, db, linked.accountId);
  }).immediate();
  return back(error);
});
