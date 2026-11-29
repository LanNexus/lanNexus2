import { expect, it } from 'bun:test';
import { Discord } from 'arctic';
import { createDiscordAuthURL } from './discord-client';

it('builds a Discord authorization URL with registered callback, scopes, state, and PKCE', () => {
  const callback = 'http://localhost:3000/api/v1/auth/discord/callback';
  const client = new Discord('test-client-id', 'test-client-secret', callback);
  const { url, state, codeVerifier } = createDiscordAuthURL(client);

  expect(url.origin).toBe('https://discord.com');
  expect(url.searchParams.get('client_id')).toBe('test-client-id');
  expect(url.searchParams.get('redirect_uri')).toBe(callback);
  expect(url.searchParams.get('scope')?.split(' ')).toEqual(['identify', 'email']);
  expect(url.searchParams.get('state')).toBe(state);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url.searchParams.get('code_challenge')).toBeTruthy();
  expect(url.toString()).not.toContain('test-client-secret');
  expect(createDiscordAuthURL(client).state).not.toBe(state);
  expect(createDiscordAuthURL(client).codeVerifier).not.toBe(codeVerifier);
});
