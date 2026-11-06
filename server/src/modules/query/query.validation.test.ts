import { describe, expect, it } from 'bun:test';
import { gameStatusQuerySchema, queryGameServerSchema } from './query.validation';

describe('queryGameServerSchema', () => {
  it('accepts a minimal valid query', () => {
    const result = queryGameServerSchema.safeParse({ type: 'minecraft', host: 'mc.example.com' });
    expect(result.success).toBe(true);
  });

  it('accepts every optional tuning field', () => {
    const result = queryGameServerSchema.safeParse({
      type: 'minecraft',
      host: 'mc.example.com',
      port: 25565,
      socketTimeout: 2000,
      attemptTimeout: 10_000,
      maxRetries: 2,
    });
    expect(result.success).toBe(true);
  });

  it('coerces numeric strings for tuning fields', () => {
    const parsed = queryGameServerSchema.parse({
      type: 'minecraft',
      host: 'mc.example.com',
      port: '25565',
      socketTimeout: '2000',
      attemptTimeout: '10000',
      maxRetries: '2',
    });
    expect(parsed.port).toBe(25565);
    expect(parsed.socketTimeout).toBe(2000);
    expect(parsed.attemptTimeout).toBe(10_000);
    expect(parsed.maxRetries).toBe(2);
  });

  it('requires a type', () => {
    expect(queryGameServerSchema.safeParse({ host: 'mc.example.com' }).success).toBe(false);
  });

  it('rejects an empty type', () => {
    expect(queryGameServerSchema.safeParse({ type: '', host: 'mc.example.com' }).success).toBe(false);
  });

  it('accepts a type of exactly 64 characters', () => {
    expect(queryGameServerSchema.safeParse({ type: 'a'.repeat(64), host: 'mc.example.com' }).success).toBe(true);
  });

  it('rejects a type longer than 64 characters', () => {
    expect(queryGameServerSchema.safeParse({ type: 'a'.repeat(65), host: 'mc.example.com' }).success).toBe(false);
  });

  describe('host', () => {
    it('accepts hostnames, single labels, IPv4, and bracketed IPv6', () => {
      const hosts = [
        'example.com',
        'sub.example.com',
        'localhost',
        'a',
        'a-b',
        '8.8.8.8',
        '255.255.255.255',
        '[::1]',
        '[2001:db8::1]',
      ];
      for (const host of hosts) {
        expect(queryGameServerSchema.safeParse({ type: 'minecraft', host }).success).toBe(true);
      }
    });

    it('accepts a host of exactly 253 characters', () => {
      expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'a'.repeat(253) }).success).toBe(true);
    });

    it('rejects URLs, credentials, paths, and ports', () => {
      const hosts = [
        'https://example.com',
        'http://example.com',
        'ftp://example.com',
        'user:pass@example.com',
        'example.com/path',
        'example.com:25565',
      ];
      for (const host of hosts) {
        expect(queryGameServerSchema.safeParse({ type: 'minecraft', host }).success).toBe(false);
      }
    });

    it('rejects malformed hosts', () => {
      const hosts = [
        '',
        'a'.repeat(254),
        '-example.com',
        'example-.com',
        'exa_mple.com',
        'exa mple.com',
        'example..com',
        'example.com.',
        'éxample.com',
        '2001:db8::1',
      ];
      for (const host of hosts) {
        expect(queryGameServerSchema.safeParse({ type: 'minecraft', host }).success).toBe(false);
      }
    });
  });

  describe('tuning bounds', () => {
    it('enforces port bounds', () => {
      expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', port: 1 }).success).toBe(true);
      expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', port: 65_535 }).success).toBe(true);
      for (const port of [0, -1, 65_536, 1.5, Number.NaN]) {
        expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', port }).success).toBe(false);
      }
    });

    it('enforces socketTimeout bounds', () => {
      expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', socketTimeout: 100 }).success).toBe(true);
      expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', socketTimeout: 30_000 }).success).toBe(true);
      for (const socketTimeout of [99, 30_001, 1.5]) {
        expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', socketTimeout }).success).toBe(false);
      }
    });

    it('enforces attemptTimeout bounds', () => {
      expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', attemptTimeout: 500 }).success).toBe(true);
      expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', attemptTimeout: 60_000 }).success).toBe(true);
      for (const attemptTimeout of [499, 60_001, 1.5]) {
        expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', attemptTimeout }).success).toBe(false);
      }
    });

    it('enforces maxRetries bounds', () => {
      expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', maxRetries: 1 }).success).toBe(true);
      expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', maxRetries: 5 }).success).toBe(true);
      for (const maxRetries of [0, -1, 6, 1.5]) {
        expect(queryGameServerSchema.safeParse({ type: 'minecraft', host: 'example.com', maxRetries }).success).toBe(false);
      }
    });
  });

  it('strips unknown fields', () => {
    const parsed = queryGameServerSchema.parse({
      type: 'minecraft',
      host: 'example.com',
      extra: 'nope',
    });
    expect((parsed as Record<string, unknown>).extra).toBeUndefined();
  });
});

describe('gameStatusQuerySchema', () => {
  it('accepts a minimal query', () => {
    const result = gameStatusQuerySchema.safeParse({ host: 'mc.example.com' });
    expect(result.success).toBe(true);
  });

  it('requires a host', () => {
    expect(gameStatusQuerySchema.safeParse({}).success).toBe(false);
  });

  it('does not expose a type field', () => {
    const parsed = gameStatusQuerySchema.parse({ host: 'mc.example.com', type: 'minecraft' });
    expect((parsed as Record<string, unknown>).type).toBeUndefined();
  });

  it('applies the same tuning bounds as the ad-hoc query schema', () => {
    expect(gameStatusQuerySchema.safeParse({ host: 'example.com', port: 65_536 }).success).toBe(false);
    expect(gameStatusQuerySchema.safeParse({ host: 'example.com', maxRetries: 0 }).success).toBe(false);
    expect(gameStatusQuerySchema.safeParse({ host: 'example.com', port: 25565, maxRetries: 2 }).success).toBe(true);
  });
});
