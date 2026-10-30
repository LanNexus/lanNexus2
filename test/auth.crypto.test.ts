import { describe, it, expect } from 'bun:test';
import { generateSessionToken, hashToken, hashPassword, verifyPassword } from '../src/auth/crypto';

describe('auth crypto', () => {
  it('generates unique session tokens', () => {
    const a = generateSessionToken();
    const b = generateSessionToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(30);
  });

  it('hashes tokens deterministically', () => {
    const token = generateSessionToken();
    expect(hashToken(token)).toBe(hashToken(token));
  });

  it('produces different hashes for different tokens', () => {
    const a = hashToken(generateSessionToken());
    const b = hashToken(generateSessionToken());
    expect(a).not.toBe(b);
  });

  it('verifies argon2id password hash', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
    expect(await verifyPassword('wrong password', hash)).toBe(false);
  });
});
