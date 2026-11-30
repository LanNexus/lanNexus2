import type { Database } from 'bun:sqlite';
import { setHeader, type H3Event } from 'h3';

export function cloudDiscord(db: Database) {
  return db.query<{ clientId: string; clientSecret: string; redirectUri: string; revision: number }, []>(`
    SELECT clientId, clientSecret, redirectUri, revision FROM discord_settings
    WHERE id = 1 AND clientId IS NOT NULL AND clientSecret IS NOT NULL AND redirectUri IS NOT NULL
  `).get();
}

export const discordStateCookie = 'lan_cloud_discord_oauth';
export const discordCookieOptions = {
  path: '/api/identity/discord/callback', sameSite: 'lax' as const, httpOnly: true, secure: !import.meta.dev,
};

export function discordHeaders(event: H3Event) {
  setHeader(event, 'Cache-Control', 'no-store');
  setHeader(event, 'Referrer-Policy', 'no-referrer');
}

export function cloudAccountUrl(lanSignIn?: string | null, error?: string, returned = false) {
  const query = new URLSearchParams();
  if (lanSignIn) query.set('lan_sign_in', lanSignIn);
  if (error) query.set('discord_error', error);
  if (returned) query.set('discord', '1');
  return query.size ? `/account?${query}` : '/account';
}
