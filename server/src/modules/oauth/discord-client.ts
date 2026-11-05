import { Discord, generateState, generateCodeVerifier } from 'arctic';
import { env, discordOAuthEnabled } from '../../config';

export const DISCORD_SCOPES = ['identify', 'email'] as const;

export const discord = new Discord(
  env.DISCORD_CLIENT_ID ?? '',
  env.DISCORD_CLIENT_SECRET ?? '',
  env.DISCORD_REDIRECT_URI ?? '',
);

export function createDiscordAuthURL(): { url: URL; state: string; codeVerifier: string } {
  const state = generateState();
  const codeVerifier = generateCodeVerifier();
  const url = discord.createAuthorizationURL(state, codeVerifier, [...DISCORD_SCOPES]);
  return { url, state, codeVerifier };
}

export { discordOAuthEnabled };
