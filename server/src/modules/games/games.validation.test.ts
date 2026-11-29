import { describe, it, expect } from 'bun:test';
import {
  createGameSchema,
  updateGameSchema,
  importGameSchema,
  finderDetailsSchema,
  downloadArtworkSchema,
} from './games.validation';

describe('createGameSchema', () => {
  it('preserves local artwork and null while rejecting malformed, credentialed, or unsupported URLs', () => {
    for (const icon of ['/uploads/games/saved.png', null, 'https://example.com/image', 'http://example.com/image']) {
      expect(createGameSchema.parse({ name: 'Artwork', type: 'Other', icon }).icon).toBe(icon);
      expect(updateGameSchema.parse({ icon }).icon).toBe(icon);
    }
    expect(updateGameSchema.parse({})).not.toHaveProperty('icon');
    for (const icon of ['', 'not a url', 'ftp://example.com/image', 'data:image/png;base64,abc', 'https://user:secret@example.com/image']) {
      expect(createGameSchema.safeParse({ name: 'Artwork', type: 'Other', icon }).success).toBe(false);
      expect(updateGameSchema.safeParse({ icon }).success).toBe(false);
    }
  });

  it('rejects acquisition blocks in Join through create, PATCH, and finder overrides', () => {
    const joinBlockly = {
      blocks: { blocks: [{ type: 'start', inputs: { DO: { block: { type: 'get_or_start_server', disabled: true } } } }] },
    };
    expect(createGameSchema.safeParse({ name: 'Game', type: 'FPS', joinBlockly }).success).toBe(false);
    expect(updateGameSchema.safeParse({ joinBlockly }).success).toBe(false);
    expect(importGameSchema.safeParse({ rawgId: '1', overrides: { joinBlockly } }).success).toBe(false);
    expect(updateGameSchema.safeParse({ playBlockly: joinBlockly }).success).toBe(true);
    expect(updateGameSchema.safeParse({ joinBlockly: null }).success).toBe(true);
  });

  it('accepts platform metadata without defaulting omitted PATCH fields', () => {
    for (const platform of ['steam', 'archive'] as const) {
      expect(createGameSchema.parse({ name: 'Game', type: 'FPS', platform }).platform).toBe(platform);
      expect(updateGameSchema.parse({ platform }).platform).toBe(platform);
      expect(importGameSchema.parse({ rawgId: '1', overrides: { platform } }).overrides?.platform).toBe(platform);
    }
    expect(updateGameSchema.parse({ name: 'Renamed' })).not.toHaveProperty('platform');
    expect(createGameSchema.safeParse({ name: 'Game', type: 'FPS', platform: 'other' }).success).toBe(false);
    expect(updateGameSchema.safeParse({ platform: null }).success).toBe(false);
  });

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

  it('distinguishes explicit file clears from omitted fields', () => {
    for (const field of ['archive', 'icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const) {
      expect(updateGameSchema.parse({ [field]: null })[field]).toBeNull();
      expect(updateGameSchema.parse({})).not.toHaveProperty(field);
      expect(createGameSchema.parse({ name: 'Test', type: 'FPS', [field]: null })[field]).toBeNull();
    }
  });
});

describe('game platform', () => {
  it.each(['steam', 'archive'])('accepts %s independently of the legacy type', (platform) => {
    expect(createGameSchema.parse({ name: 'Game', type: 'custom', platform }))
      .toMatchObject({ type: 'custom', platform });
    expect(updateGameSchema.parse({ platform })).toEqual({ platform });
  });

  it.each(['Steam', 'ARCHIVE', 'custom', '', null, 1])('rejects invalid platform %j on create and PATCH', (platform) => {
    expect(createGameSchema.safeParse({ name: 'Game', type: 'FPS', platform }).success).toBe(false);
    expect(updateGameSchema.safeParse({ platform }).success).toBe(false);
  });

  it('does not inject a platform into an unrelated PATCH', () => {
    expect(updateGameSchema.parse({ name: 'Renamed' })).toEqual({ name: 'Renamed' });
    expect(createGameSchema.safeParse({ name: 'Legacy client', type: 'archive' }).success).toBe(true);
  });
});

describe('script fields (install/uninstall/play/join/stop/query)', () => {
  const scriptFields = ['install', 'uninstall', 'play', 'join', 'stop', 'query'] as const;

  describe('createGameSchema', () => {
    it('accepts null for every script field and preserves it', () => {
      for (const field of scriptFields) {
        const result = createGameSchema.safeParse({
          name: 'Test Game',
          type: 'FPS',
          [field]: null,
        });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data[field]).toBeNull();
        }
      }
    });

    it('allows omitting every script field', () => {
      const result = createGameSchema.safeParse({ name: 'Test Game', type: 'FPS' });
      expect(result.success).toBe(true);
      if (result.success) {
        for (const field of scriptFields) {
          expect(result.data[field]).toBeUndefined();
        }
      }
    });

    it('accepts a non-empty script string', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        install: 'echo install',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.install).toBe('echo install');
      }
    });

    it('accepts an empty script string', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        install: '',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.install).toBe('');
      }
    });

    it('rejects a non-string, non-null script value', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        install: 123,
      });
      expect(result.success).toBe(false);
    });

    it('rejects a script longer than 100,000 characters', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        install: 'a'.repeat(100_001),
      });
      expect(result.success).toBe(false);
    });

    it('accepts a script of exactly 100,000 characters', () => {
      const result = createGameSchema.safeParse({
        name: 'Test Game',
        type: 'FPS',
        install: 'a'.repeat(100_000),
      });
      expect(result.success).toBe(true);
    });
  });

  describe('updateGameSchema', () => {
    it('accepts null for every script field and preserves it (regression: clearing a script)', () => {
      for (const field of scriptFields) {
        const result = updateGameSchema.safeParse({ [field]: null });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data[field]).toBeNull();
        }
      }
    });

    it('parses { install: null } to an object containing install: null', () => {
      expect(updateGameSchema.parse({ install: null })).toEqual({ install: null });
    });

    it('accepts a non-empty script string', () => {
      const result = updateGameSchema.safeParse({ play: 'echo play' });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.play).toBe('echo play');
      }
    });

    it('accepts an empty script string', () => {
      const result = updateGameSchema.safeParse({ stop: '' });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.stop).toBe('');
      }
    });

    it('allows omitting script fields (partial update)', () => {
      const result = updateGameSchema.safeParse({});
      expect(result.success).toBe(true);
      if (result.success) {
        for (const field of scriptFields) {
          expect(result.data[field]).toBeUndefined();
        }
      }
    });

    it('rejects a non-string, non-null script value', () => {
      expect(updateGameSchema.safeParse({ install: 42 }).success).toBe(false);
      expect(updateGameSchema.safeParse({ query: true }).success).toBe(false);
    });

    it('rejects a script longer than 100,000 characters', () => {
      expect(updateGameSchema.safeParse({ install: 'a'.repeat(100_001) }).success).toBe(false);
    });
  });
});

describe('game Join contracts', () => {
  it('preserves the independent pair on create, PATCH, and finder overrides', () => {
    const pair = { join: 'await run(executable, { connect: gameServerIp });', joinBlockly: { blocks: { blocks: [] } } };
    expect(createGameSchema.parse({ name: 'Game', type: 'FPS', play: 'play();', ...pair }))
      .toMatchObject({ play: 'play();', ...pair });
    expect(updateGameSchema.parse(pair)).toEqual(pair);
    expect(importGameSchema.parse({ rawgId: '1', overrides: pair }).overrides).toEqual(pair);
  });

  it('preserves explicit clears and leaves omitted fields absent', () => {
    const pair = { join: null, joinBlockly: null };
    expect(updateGameSchema.parse(pair)).toEqual(pair);
    expect(createGameSchema.parse({ name: 'Game', type: 'FPS', ...pair })).toMatchObject(pair);
    expect(importGameSchema.parse({ igdbId: '1', overrides: pair }).overrides).toEqual(pair);
    for (const parsed of [updateGameSchema.parse({ play: 'play();' }), createGameSchema.parse({ name: 'Game', type: 'FPS' })]) {
      expect(parsed).not.toHaveProperty('join');
      expect(parsed).not.toHaveProperty('joinBlockly');
    }
  });

  it('enforces the existing script limit and record workspace shape', () => {
    for (const schema of [createGameSchema.partial(), updateGameSchema]) {
      expect(schema.safeParse({ join: 'a'.repeat(100_000), joinBlockly: {} }).success).toBe(true);
      expect(schema.safeParse({ join: '' }).success).toBe(true);
      expect(schema.safeParse({ join: 'a'.repeat(100_001) }).success).toBe(false);
      expect(schema.safeParse({ join: 42 }).success).toBe(false);
      expect(schema.safeParse({ joinBlockly: [] }).success).toBe(false);
    }
  });
});

describe('createGameSchema igdbId', () => {
  it('accepts an optional igdbId', () => {
    expect(createGameSchema.safeParse({ name: 'Test Game', type: 'FPS', igdbId: '12345' }).success).toBe(true);
  });

  it('accepts an igdbId of exactly 50 characters', () => {
    expect(createGameSchema.safeParse({ name: 'Test Game', type: 'FPS', igdbId: 'i'.repeat(50) }).success).toBe(true);
  });

  it('rejects an igdbId longer than 50 characters', () => {
    expect(createGameSchema.safeParse({ name: 'Test Game', type: 'FPS', igdbId: 'i'.repeat(51) }).success).toBe(false);
  });

  it('rejects a non-string igdbId', () => {
    expect(createGameSchema.safeParse({ name: 'Test Game', type: 'FPS', igdbId: 12345 }).success).toBe(false);
  });

  it('allows omitting igdbId', () => {
    expect(createGameSchema.safeParse({ name: 'Test Game', type: 'FPS' }).success).toBe(true);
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
    expect(importGameSchema.safeParse({ rawgId: 'rawg-1', igdbId: 'igdb-1' }).success).toBe(true);
  });

  it('accepts sgdbId alongside igdbId', () => {
    expect(importGameSchema.safeParse({ igdbId: 'igdb-1', sgdbId: 'sgdb-1' }).success).toBe(true);
  });

  it('rejects a request without rawgId or igdbId', () => {
    expect(importGameSchema.safeParse({ sgdbId: 'sgdb-1' }).success).toBe(false);
    expect(importGameSchema.safeParse({}).success).toBe(false);
    expect(importGameSchema.safeParse({ steamAppId: '730' }).success).toBe(false);
  });

  it('enforces the 50 character limit on ids', () => {
    expect(importGameSchema.safeParse({ rawgId: 'r'.repeat(51) }).success).toBe(false);
    expect(importGameSchema.safeParse({ igdbId: 'i'.repeat(51) }).success).toBe(false);
    expect(importGameSchema.safeParse({ igdbId: 'i'.repeat(50), sgdbId: 's'.repeat(51) }).success).toBe(false);
    expect(importGameSchema.safeParse({ rawgId: 'r'.repeat(50), igdbId: 'i'.repeat(50) }).success).toBe(true);
  });

  it('rejects non-string ids', () => {
    expect(importGameSchema.safeParse({ rawgId: 1 }).success).toBe(false);
    expect(importGameSchema.safeParse({ igdbId: 1 }).success).toBe(false);
    expect(importGameSchema.safeParse({ sgdbId: 1, igdbId: 'igdb-1' }).success).toBe(false);
  });
});

describe('finderDetailsSchema', () => {
  it('accepts a rawg provider', () => {
    expect(finderDetailsSchema.safeParse({ provider: 'rawg', externalId: '123' }).success).toBe(true);
  });

  it('accepts an igdb provider', () => {
    expect(finderDetailsSchema.safeParse({ provider: 'igdb', externalId: '123' }).success).toBe(true);
  });

  it('rejects an unsupported provider', () => {
    expect(finderDetailsSchema.safeParse({ provider: 'steamgriddb', externalId: '123' }).success).toBe(false);
  });

  it('requires a non-empty externalId', () => {
    expect(finderDetailsSchema.safeParse({ provider: 'igdb', externalId: '' }).success).toBe(false);
    expect(finderDetailsSchema.safeParse({ provider: 'igdb' }).success).toBe(false);
  });

  it('enforces the externalId length limit', () => {
    expect(finderDetailsSchema.safeParse({ provider: 'igdb', externalId: 'e'.repeat(50) }).success).toBe(true);
    expect(finderDetailsSchema.safeParse({ provider: 'igdb', externalId: 'e'.repeat(51) }).success).toBe(false);
  });

  it('rejects a non-string externalId', () => {
    expect(finderDetailsSchema.safeParse({ provider: 'igdb', externalId: 123 }).success).toBe(false);
  });
});

describe('downloadArtworkSchema', () => {
  it('accepts a partial selection without metadata provider IDs', () => {
    expect(downloadArtworkSchema.parse({ sgdbId: '123', assets: { icon: 4 } })).toEqual({ sgdbId: '123', assets: { icon: 4 } });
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
