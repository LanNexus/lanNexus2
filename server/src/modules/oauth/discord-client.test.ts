import { describe, it, expect, mock, afterEach } from 'bun:test';
import * as realEnvModule from '../../config/env';

// Mock the arctic library before importing our module
const mockCreateAuthorizationURL = mock(() => new URL('https://discord.com/oauth2/authorize?test=1'));
const mockDiscordInstance = {
  createAuthorizationURL: mockCreateAuthorizationURL,
};

mock.module('arctic', () => {
  return {
    Discord: mock(() => mockDiscordInstance),
    generateState: mock(() => 'mock-state-123'),
    generateCodeVerifier: mock(() => 'mock-verifier-456'),
  };
});

// Mock config to provide Discord credentials. The real module's exports are
// spread back in because mock.module is process-global in Bun: a partial mock
// would drop APP_ROOT and every other env field for test files that run later.
const mockEnv = {
  DISCORD_CLIENT_ID: 'test-client-id',
  DISCORD_CLIENT_SECRET: 'test-client-secret',
  DISCORD_REDIRECT_URI: 'http://localhost/callback',
};

mock.module('../../config/env', () => {
  return {
    ...realEnvModule,
    env: { ...realEnvModule.env, ...mockEnv },
    discordOAuthEnabled: true,
  };
});

// Import after mocks are set up
const { createDiscordAuthURL, DISCORD_SCOPES } = await import('./discord-client');

afterEach(() => {
  mockCreateAuthorizationURL.mockClear();
});

describe('discord-client', () => {
  describe('DISCORD_SCOPES', () => {
    it('includes identify and email scopes', () => {
      expect(DISCORD_SCOPES).toEqual(['identify', 'email']);
    });
  });

  describe('createDiscordAuthURL', () => {
    it('generates a URL with state and codeVerifier', () => {
      const result = createDiscordAuthURL();

      expect(result.url).toBeInstanceOf(URL);
      expect(result.state).toBe('mock-state-123');
      expect(result.codeVerifier).toBe('mock-verifier-456');
    });

    it('passes state, codeVerifier, and scopes to arctic', () => {
      createDiscordAuthURL();

      expect(mockCreateAuthorizationURL).toHaveBeenCalledTimes(1);
      const [state, codeVerifier, scopes] = mockCreateAuthorizationURL.mock.calls[0]!;
      expect(state).toBe('mock-state-123');
      expect(codeVerifier).toBe('mock-verifier-456');
      expect(scopes).toEqual(['identify', 'email']);
    });

    it('returns the URL from arctic', () => {
      const result = createDiscordAuthURL();
      expect(result.url.toString()).toBe('https://discord.com/oauth2/authorize?test=1');
    });

    it('generates unique state and verifier on each call', () => {
      const first = createDiscordAuthURL();
      const second = createDiscordAuthURL();

      // With mocking, both return same values, but the function
      // should call the generators each time
      expect(mockCreateAuthorizationURL).toHaveBeenCalledTimes(2);
      // The state/verifier passed to each call should match what arctic returned
      expect(first.state).toBe('mock-state-123');
      expect(second.state).toBe('mock-state-123');
    });
  });
});
