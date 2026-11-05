import { describe, it, expect } from 'bun:test';
import { createOAuthStateCookie, parseOAuthStateCookie, clearOAuthStateCookie } from './oauth-state';

describe('oauth-state cookie', () => {
  describe('createOAuthStateCookie', () => {
    it('produces a Set-Cookie header with required attributes', () => {
      const cookie = createOAuthStateCookie('state123', 'verifier456');

      expect(cookie).toContain('oauth_state=');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Path=/');
      expect(cookie).toContain('Max-Age=600');
    });

    it('includes Secure flag in production', () => {
      const original = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const cookie = createOAuthStateCookie('s', 'v');
        expect(cookie).toContain('Secure');
      } finally {
        process.env.NODE_ENV = original;
      }
    });

    it('omits Secure flag in non-production', () => {
      const original = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';
      try {
        const cookie = createOAuthStateCookie('s', 'v');
        expect(cookie).not.toContain('Secure');
      } finally {
        process.env.NODE_ENV = original;
      }
    });

    it('encodes state and codeVerifier as base64url', () => {
      const cookie = createOAuthStateCookie('my-state', 'my-verifier');
      const value = cookie.split('=')[1]!.split(';')[0]!;
      const decoded = Buffer.from(value, 'base64url').toString('utf-8');
      const parsed = JSON.parse(decoded);
      expect(parsed.state).toBe('my-state');
      expect(parsed.codeVerifier).toBe('my-verifier');
    });
  });

  describe('parseOAuthStateCookie', () => {
    it('roundtrips with createOAuthStateCookie', () => {
      const state = 'csrf-state-value';
      const verifier = 'pkce-code-verifier';
      const cookie = createOAuthStateCookie(state, verifier);

      const parsed = parseOAuthStateCookie(cookie);
      expect(parsed).not.toBeNull();
      expect(parsed!.state).toBe(state);
      expect(parsed!.codeVerifier).toBe(verifier);
    });

    it('returns null for undefined cookie header', () => {
      expect(parseOAuthStateCookie(undefined)).toBeNull();
    });

    it('returns null for empty string', () => {
      expect(parseOAuthStateCookie('')).toBeNull();
    });

    it('returns null when cookie name is not present', () => {
      expect(parseOAuthStateCookie('other_cookie=value')).toBeNull();
    });

    it('returns null for invalid base64url', () => {
      expect(parseOAuthStateCookie('oauth_state=!!!not-valid-base64!!!')).toBeNull();
    });

    it('returns null for valid base64 but invalid JSON', () => {
      const encoded = Buffer.from('not json').toString('base64url');
      expect(parseOAuthStateCookie(`oauth_state=${encoded}`)).toBeNull();
    });

    it('returns null when state field is missing', () => {
      const encoded = Buffer.from(JSON.stringify({ codeVerifier: 'v' })).toString('base64url');
      expect(parseOAuthStateCookie(`oauth_state=${encoded}`)).toBeNull();
    });

    it('returns null when codeVerifier field is missing', () => {
      const encoded = Buffer.from(JSON.stringify({ state: 's' })).toString('base64url');
      expect(parseOAuthStateCookie(`oauth_state=${encoded}`)).toBeNull();
    });

    it('returns null when state is not a string', () => {
      const encoded = Buffer.from(JSON.stringify({ state: 42, codeVerifier: 'v' })).toString('base64url');
      expect(parseOAuthStateCookie(`oauth_state=${encoded}`)).toBeNull();
    });

    it('extracts cookie from multi-cookie header', () => {
      const cookie = createOAuthStateCookie('target-state', 'target-verifier');
      const multiCookie = `session=abc123; ${cookie.split(';')[0]}; other=xyz`;
      const parsed = parseOAuthStateCookie(multiCookie);
      expect(parsed).not.toBeNull();
      expect(parsed!.state).toBe('target-state');
    });
  });

  describe('clearOAuthStateCookie', () => {
    it('produces a header that expires the cookie', () => {
      const cookie = clearOAuthStateCookie();

      expect(cookie).toContain('oauth_state=;');
      expect(cookie).toContain('Max-Age=0');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Path=/');
    });

    it('parsing a cleared cookie returns null', () => {
      const cleared = clearOAuthStateCookie();
      expect(parseOAuthStateCookie(cleared)).toBeNull();
    });
  });
});
