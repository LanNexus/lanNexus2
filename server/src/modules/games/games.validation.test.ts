import { describe, it, expect } from 'bun:test';
import {
  createGameSchema,
  updateGameSchema,
  importGameSchema,
  finderDetailsSchema,
  downloadArtworkSchema,
} from './games.validation';

describe('createGameSchema', () => {
  describe('archive field', () => {
    it('accepts a valid local archive path', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '/uploads/games/archives/abc123.zip',
      });
      expect(result.success).toBe(true);
    });

    it('rejects external URLs', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: 'https://evil.com/malware.zip',
      });
      expect(result.success).toBe(false);
    });

    it('rejects paths without .zip extension', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '/uploads/games/archives/abc123.html',
      });
      expect(result.success).toBe(false);
    });

    it('rejects path traversal attempts', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '/uploads/games/archives/../../../etc/passwd.zip',
      });
      expect(result.success).toBe(false);
    });

    it('rejects paths in the wrong directory', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '/uploads/games/abc123.zip',
      });
      expect(result.success).toBe(false);
    });

    it('allows omitting archive', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
      });
      expect(result.success).toBe(true);
    });

    it('rejects empty string archive', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        archive: '',
      });
      expect(result.success).toBe(false);
    });
  });
});

describe('updateGameSchema', () => {
  it('allows partial update with archive', () => {
    const result = updateGameSchema.safeParse({
      archive: '/uploads/games/archives/new-archive.zip',
    });

    expect(result.success).toBe(true);
  });

  it('allows removing archive by setting to empty', () => {
    const result = updateGameSchema.safeParse({});
    expect(result.success).toBe(true);
  });
});

describe('createGameSchema igdbId', () => {
  it('accepts an optional igdbId', () => {
    const result = createGameSchema.safeParse({
      name: 'Test Game',
      type: 'FPS',
      igdbId: '12345',
    });
    expect(result.success).toBe(true);
  });

  it('accepts an igdbId of exactly 50 characters', () => {
    const result = createGameSchema.safeParse({
      name: 'Test Game',
      type: 'FPS',
      igdbId: 'i'.repeat(50),
    });
    expect(result.success).toBe(true);
  });

  it('rejects an igdbId longer than 50 characters', () => {
    const result = createGameSchema.safeParse({
      name: 'Test Game',
      type: 'FPS',
      igdbId: 'i'.repeat(51),
    });
    expect(result.success).toBe(false);
  });

  it('rejects a non-string igdbId', () => {
    const result = createGameSchema.safeParse({
      name: 'Test Game',
      type: 'FPS',
      igdbId: 12345,
    });
    expect(result.success).toBe(false);
  });

  it('allows omitting igdbId', () => {
    const result = createGameSchema.safeParse({
      name: 'Test Game',
      type: 'FPS',
    });
    expect(result.success).toBe(true);
  });
});

describe('importGameSchema', () => {
  it('accepts a rawgId alone', () => {
    expect(importGameSchema.safeParse({ rawgId: 'rawg-1' }).success).toBe(true);
  });

  it('accepts an igdbId alone', () => {
    expect(importGameSchema.safeParse({ igdbId: 'igdb-1' }).success).toBe(true);
  });

  it('accepts both rawgId and igdbId', () => {
    expect(
      importGameSchema.safeParse({ rawgId: 'rawg-1', igdbId: 'igdb-1' }).success,
    ).toBe(true);
  });

  it('accepts sgdbId alongside igdbId', () => {
    expect(
      importGameSchema.safeParse({ igdbId: 'igdb-1', sgdbId: 'sgdb-1' }).success,
    ).toBe(true);
  });

  it('rejects a request without rawgId or igdbId', () => {
    expect(importGameSchema.safeParse({ sgdbId: 'sgdb-1' }).success).toBe(false);
    expect(importGameSchema.safeParse({}).success).toBe(false);
    expect(importGameSchema.safeParse({ steamAppId: '730' }).success).toBe(false);
  });

  it('enforces the 50 character limit on ids', () => {
    expect(importGameSchema.safeParse({ rawgId: 'r'.repeat(51) }).success).toBe(false);
    expect(importGameSchema.safeParse({ igdbId: 'i'.repeat(51) }).success).toBe(false);
    expect(
      importGameSchema.safeParse({ igdbId: 'i'.repeat(50), sgdbId: 's'.repeat(51) }).success,
    ).toBe(false);
    expect(
      importGameSchema.safeParse({ rawgId: 'r'.repeat(50), igdbId: 'i'.repeat(50) }).success,
    ).toBe(true);
  });

  it('rejects non-string ids', () => {
    expect(importGameSchema.safeParse({ rawgId: 1 }).success).toBe(false);
    expect(importGameSchema.safeParse({ igdbId: 1 }).success).toBe(false);
    expect(importGameSchema.safeParse({ sgdbId: 1, igdbId: 'igdb-1' }).success).toBe(false);
  });
});

describe('finderDetailsSchema', () => {
  it('accepts a rawg provider', () => {
    expect(
      finderDetailsSchema.safeParse({ provider: 'rawg', externalId: '123' }).success,
    ).toBe(true);
  });

  it('accepts an igdb provider', () => {
    expect(
      finderDetailsSchema.safeParse({ provider: 'igdb', externalId: '123' }).success,
    ).toBe(true);
  });

  it('rejects an unsupported provider', () => {
    expect(
      finderDetailsSchema.safeParse({ provider: 'steamgriddb', externalId: '123' }).success,
    ).toBe(false);
  });

  it('requires a non-empty externalId', () => {
    expect(finderDetailsSchema.safeParse({ provider: 'igdb', externalId: '' }).success).toBe(
      false,
    );
    expect(finderDetailsSchema.safeParse({ provider: 'igdb' }).success).toBe(false);
  });

  it('enforces the externalId length limit', () => {
    expect(
      finderDetailsSchema.safeParse({ provider: 'igdb', externalId: 'e'.repeat(50) }).success,
    ).toBe(true);
    expect(
      finderDetailsSchema.safeParse({ provider: 'igdb', externalId: 'e'.repeat(51) }).success,
    ).toBe(false);
  });

  it('rejects a non-string externalId', () => {
    expect(finderDetailsSchema.safeParse({ provider: 'igdb', externalId: 123 }).success).toBe(
      false,
    );
  });
});

describe('downloadArtworkSchema', () => {
  it('accepts a partial selection without metadata provider IDs', () => {
    expect(downloadArtworkSchema.parse({ sgdbId: '123', assets: { icon: 4 } }))
      .toEqual({ sgdbId: '123', assets: { icon: 4 } });
  });

  it('rejects empty selections, invalid IDs, and unknown categories', () => {
    for (const input of [
      { sgdbId: '123', assets: {} },
      { sgdbId: '../123', assets: { icon: 4 } },
      { sgdbId: '123', assets: { icon: 0 } },
      { sgdbId: '123', assets: { icon: 1.5 } },
      { sgdbId: '123', assets: { headerImage: 4 } },
    ]) {
      expect(downloadArtworkSchema.safeParse(input).success).toBe(false);
    }
  });
});
