import { Discord, generateState, generateCodeVerifier } from 'arctic';
import { getDiscordCredentials } from '@/modules/integrations/integrations.service';

export const DISCORD_SCOPES = ['identify', 'email'] as const;

export function getDiscordClient(): Discord | null {
  const credentials = getDiscordCredentials();
  return credentials ? new Discord(credentials.clientId, credentials.clientSecret, credentials.redirectUri) : null;
}

export function createDiscordAuthURL(discord: Discord): { url: URL; state: string; codeVerifier: string } {
  const state = generateState();
  const codeVerifier = generateCodeVerifier();
  const url = discord.createAuthorizationURL(state, codeVerifier, [...DISCORD_SCOPES]);
  return { url, state, codeVerifier };
}
