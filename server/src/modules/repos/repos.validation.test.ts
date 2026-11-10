import { describe, expect, it } from 'bun:test';
import {
  createRepoSchema,
  updateRepoSchema,
  listReposSchema,
  repoIdParamsSchema,
  repoGameParamsSchema,
  repoImageParamsSchema,
  listRemoteGamesSchema,
  listAllRemoteGamesSchema,
  uploadRepoGameSchema,
} from './repos.validation';

describe('createRepoSchema', () => {
  it('accepts a valid https base URL', () => {
    const result = createRepoSchema.safeParse({
      name: 'My Repo',
      baseUrl: 'https://repo.example.com',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.name).toBe('My Repo');
    expect(result.data.baseUrl).toBe('https://repo.example.com');
  });

  it('accepts an http URL with a port and path', () => {
    const result = createRepoSchema.safeParse({
      name: 'Repo',
      baseUrl: 'http://repo.example.com:4000/base',
    });
    expect(result.success).toBe(true);
  });

  it('strips trailing slashes from the base URL', () => {
    const result = createRepoSchema.safeParse({
      name: 'Repo',
      baseUrl: 'https://repo.example.com/path///',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.baseUrl).toBe('https://repo.example.com/path');
  });

  it('trims surrounding whitespace before validating', () => {
    const result = createRepoSchema.safeParse({
      name: '  Repo  ',
      baseUrl: '  https://repo.example.com  ',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.name).toBe('Repo');
    expect(result.data.baseUrl).toBe('https://repo.example.com');
  });

  it('rejects non-http(s) schemes', () => {
    const bad = [
      'ftp://example.com',
      'file:///etc/passwd',
      'ws://example.com',
      'wss://example.com',
      'javascript:alert(1)',
      'data:text/plain,hi',
    ];
    for (const baseUrl of bad) {
      expect(createRepoSchema.safeParse({ name: 'Repo', baseUrl }).success).toBe(false);
    }
  });

  it('rejects URLs containing credentials', () => {
    const bad = [
      'http://user:pass@example.com',
      'https://user@example.com',
      'http://:pass@example.com',
    ];
    for (const baseUrl of bad) {
      expect(createRepoSchema.safeParse({ name: 'Repo', baseUrl }).success).toBe(false);
    }
  });

  it('rejects URLs containing a query string', () => {
    const bad = [
      'http://example.com/?page=1',
      'http://example.com?page=1',
      'https://example.com/path?x=y',
    ];
    for (const baseUrl of bad) {
      expect(createRepoSchema.safeParse({ name: 'Repo', baseUrl }).success).toBe(false);
    }
  });

  it('rejects URLs containing a hash', () => {
    const bad = [
      'http://example.com/#frag',
      'http://example.com#frag',
      'https://example.com/path#top',
    ];
    for (const baseUrl of bad) {
      expect(createRepoSchema.safeParse({ name: 'Repo', baseUrl }).success).toBe(false);
    }
  });

  it('rejects malformed URLs', () => {
    const bad = ['not-a-url', 'example.com', 'http://', 'http:///', '//example.com', '://example.com'];
    for (const baseUrl of bad) {
      expect(createRepoSchema.safeParse({ name: 'Repo', baseUrl }).success).toBe(false);
    }
  });

  it('rejects a missing base URL', () => {
    expect(createRepoSchema.safeParse({ name: 'Repo' }).success).toBe(false);
  });

  it('rejects an empty or whitespace-only base URL', () => {
    for (const baseUrl of ['', '   ']) {
      expect(createRepoSchema.safeParse({ name: 'Repo', baseUrl }).success).toBe(false);
    }
  });

  it('rejects a missing name', () => {
    expect(createRepoSchema.safeParse({ baseUrl: 'https://example.com' }).success).toBe(false);
  });

  it('rejects an empty or whitespace-only name', () => {
    for (const name of ['', '   ']) {
      expect(
        createRepoSchema.safeParse({ name, baseUrl: 'https://example.com' }).success,
      ).toBe(false);
    }
  });

  it('accepts a name of exactly 255 characters', () => {
    const result = createRepoSchema.safeParse({
      name: 'n'.repeat(255),
      baseUrl: 'https://example.com',
    });
    expect(result.success).toBe(true);
  });

  it('rejects a name longer than 255 characters', () => {
    const result = createRepoSchema.safeParse({
      name: 'n'.repeat(256),
      baseUrl: 'https://example.com',
    });
    expect(result.success).toBe(false);
  });

  it('accepts a base URL of exactly 500 characters', () => {
    const baseUrl = `https://example.com/${'a'.repeat(480)}`;
    expect(baseUrl).toHaveLength(500);
    const result = createRepoSchema.safeParse({ name: 'Repo', baseUrl });
    expect(result.success).toBe(true);
  });

  it('rejects a base URL longer than 500 characters', () => {
    const baseUrl = `https://example.com/${'a'.repeat(481)}`;
    expect(baseUrl).toHaveLength(501);
    const result = createRepoSchema.safeParse({ name: 'Repo', baseUrl });
    expect(result.success).toBe(false);
  });

  describe('authToken', () => {
    const base = { name: 'Repo', baseUrl: 'https://example.com' };

    it('accepts a token string', () => {
      const result = createRepoSchema.safeParse({ ...base, authToken: 'secret-token' });
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.authToken).toBe('secret-token');
    });

    it('accepts null and an omitted token', () => {
      const nullResult = createRepoSchema.safeParse({ ...base, authToken: null });
      expect(nullResult.success).toBe(true);
      if (!nullResult.success) return;
      expect(nullResult.data.authToken).toBeNull();

      const omitted = createRepoSchema.safeParse(base);
      expect(omitted.success).toBe(true);
      if (!omitted.success) return;
      expect(omitted.data.authToken).toBeUndefined();
    });

    it('maps an empty string to null', () => {
      const result = createRepoSchema.safeParse({ ...base, authToken: '' });
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.authToken).toBeNull();
    });

    it('rejects non-string tokens', () => {
      for (const authToken of [123, true, {}, []]) {
        expect(createRepoSchema.safeParse({ ...base, authToken }).success).toBe(false);
      }
    });

    it('rejects tokens longer than 512 characters', () => {
      const result = createRepoSchema.safeParse({ ...base, authToken: 't'.repeat(513) });
      expect(result.success).toBe(false);
    });
  });
});

describe('uploadRepoGameSchema', () => {
  it('accepts a local game UUID', () => {
    const uuid = '95426a01-2fae-42ae-b76a-98c40f81fa67';
    const result = uploadRepoGameSchema.safeParse({ gameId: uuid });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.gameId).toBe(uuid);
  });

  it('rejects missing and malformed game ids', () => {
    const bad = ['', 'has space', 'has/slash', 'has.dot', 'a'.repeat(65), 'bad@id'];
    for (const gameId of bad) {
      expect(uploadRepoGameSchema.safeParse({ gameId }).success).toBe(false);
    }
    expect(uploadRepoGameSchema.safeParse({}).success).toBe(false);
  });
});

describe('updateRepoSchema', () => {
  it('allows an empty update', () => {
    expect(updateRepoSchema.safeParse({}).success).toBe(true);
  });

  it('allows updating only the name', () => {
    const result = updateRepoSchema.safeParse({ name: 'Renamed' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.name).toBe('Renamed');
    expect(result.data.baseUrl).toBeUndefined();
  });

  it('allows updating only the base URL and strips trailing slashes', () => {
    const result = updateRepoSchema.safeParse({ baseUrl: 'https://repo.example.com///' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.baseUrl).toBe('https://repo.example.com');
  });

  it('applies the same URL rules as createRepoSchema', () => {
    expect(updateRepoSchema.safeParse({ baseUrl: 'ftp://example.com' }).success).toBe(false);
    expect(updateRepoSchema.safeParse({ baseUrl: 'https://example.com/?q=1' }).success).toBe(false);
    expect(
      updateRepoSchema.safeParse({ baseUrl: 'https://user:pass@example.com' }).success,
    ).toBe(false);
  });

  it('applies the same name rules as createRepoSchema', () => {
    expect(updateRepoSchema.safeParse({ name: '' }).success).toBe(false);
    expect(updateRepoSchema.safeParse({ name: 'n'.repeat(256) }).success).toBe(false);
  });

  it('maps an empty authToken string to null (clear) and null to null', () => {
    const blank = updateRepoSchema.safeParse({ authToken: '' });
    expect(blank.success).toBe(true);
    if (!blank.success) return;
    expect(blank.data.authToken).toBeNull();

    const nulled = updateRepoSchema.safeParse({ authToken: null });
    expect(nulled.success).toBe(true);
    if (!nulled.success) return;
    expect(nulled.data.authToken).toBeNull();
  });

  it('keeps the token unchanged when the field is omitted', () => {
    const result = updateRepoSchema.safeParse({ name: 'Renamed' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.authToken).toBeUndefined();
  });

  it('accepts a replacement token string', () => {
    const result = updateRepoSchema.safeParse({ authToken: 'new-token' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.authToken).toBe('new-token');
  });
});

describe('listReposSchema', () => {
  it('accepts an empty query', () => {
    expect(listReposSchema.safeParse({}).success).toBe(true);
  });

  it('coerces numeric strings to integers', () => {
    const result = listReposSchema.safeParse({ page: '2', perPage: '50' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.page).toBe(2);
    expect(result.data.perPage).toBe(50);
  });

  it('rejects non-numeric, zero, negative, and decimal page values', () => {
    for (const page of ['abc', '0', '-1', '1.5', '']) {
      expect(listReposSchema.safeParse({ page }).success).toBe(false);
    }
  });

  it('caps perPage at 100', () => {
    expect(listReposSchema.safeParse({ perPage: '100' }).success).toBe(true);
    expect(listReposSchema.safeParse({ perPage: '101' }).success).toBe(false);
    expect(listReposSchema.safeParse({ perPage: '0' }).success).toBe(false);
  });

  it('limits search to 255 characters', () => {
    expect(listReposSchema.safeParse({ search: 'x'.repeat(255) }).success).toBe(true);
    expect(listReposSchema.safeParse({ search: 'x'.repeat(256) }).success).toBe(false);
  });

  it('rejects non-string search values', () => {
    expect(listReposSchema.safeParse({ search: 42 }).success).toBe(false);
  });
});

describe('repoIdParamsSchema', () => {
  it('coerces a numeric id string', () => {
    const result = repoIdParamsSchema.safeParse({ id: '42' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.id).toBe(42);
  });

  it('rejects missing, non-numeric, zero, negative, and decimal ids', () => {
    for (const input of [{}, { id: 'abc' }, { id: '0' }, { id: '-5' }, { id: '1.5' }, { id: '' }]) {
      expect(repoIdParamsSchema.safeParse(input).success).toBe(false);
    }
  });
});

describe('repoGameParamsSchema', () => {
  it('accepts a valid game id', () => {
    const result = repoGameParamsSchema.safeParse({ id: '1', gameId: 'ABC-123_xyz' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.gameId).toBe('ABC-123_xyz');
  });

  it('rejects invalid game ids', () => {
    const bad = [
      '',
      'has space',
      'has/slash',
      'has.dot',
      'has@sign',
      'unicode-émoji',
      'a'.repeat(65),
      'a'.repeat(64) + '!',
    ];
    for (const gameId of bad) {
      expect(repoGameParamsSchema.safeParse({ id: '1', gameId }).success).toBe(false);
    }
  });

  it('rejects invalid repo ids alongside valid game ids', () => {
    expect(repoGameParamsSchema.safeParse({ id: 'abc', gameId: 'game-1' }).success).toBe(false);
    expect(repoGameParamsSchema.safeParse({ id: '0', gameId: 'game-1' }).success).toBe(false);
  });
});

describe('repoImageParamsSchema', () => {
  it('accepts a valid image file name', () => {
    const result = repoImageParamsSchema.safeParse({
      id: '1',
      gameId: 'game-1',
      file: 'icon.min.png',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.file).toBe('icon.min.png');
  });

  it('rejects path-like and otherwise invalid file names', () => {
    const bad = [
      '',
      '../evil.png',
      '..\\evil.png',
      'sub/dir.png',
      'a b.png',
      'a:b.png',
      'a*b.png',
    ];
    for (const file of bad) {
      expect(
        repoImageParamsSchema.safeParse({ id: '1', gameId: 'game-1', file }).success,
      ).toBe(false);
    }
  });

  it('rejects invalid game ids and repo ids', () => {
    expect(
      repoImageParamsSchema.safeParse({ id: 'x', gameId: 'game-1', file: 'a.png' }).success,
    ).toBe(false);
    expect(
      repoImageParamsSchema.safeParse({ id: '1', gameId: 'bad id', file: 'a.png' }).success,
    ).toBe(false);
  });
});

describe('listRemoteGamesSchema', () => {
  it('accepts an empty query', () => {
    expect(listRemoteGamesSchema.safeParse({}).success).toBe(true);
  });

  it('coerces pagination and passes filters through', () => {
    const result = listRemoteGamesSchema.safeParse({
      page: '1',
      perPage: '20',
      search: 'rpg',
      type: 'fps',
      status: 'Published',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.page).toBe(1);
    expect(result.data.perPage).toBe(20);
    expect(result.data.search).toBe('rpg');
    expect(result.data.type).toBe('fps');
    expect(result.data.status).toBe('Published');
  });

  it('rejects invalid pagination values', () => {
    expect(listRemoteGamesSchema.safeParse({ page: 'abc' }).success).toBe(false);
    expect(listRemoteGamesSchema.safeParse({ page: '0' }).success).toBe(false);
    expect(listRemoteGamesSchema.safeParse({ perPage: '101' }).success).toBe(false);
  });

  it('limits filter strings', () => {
    expect(listRemoteGamesSchema.safeParse({ search: 's'.repeat(256) }).success).toBe(false);
    expect(listRemoteGamesSchema.safeParse({ type: 't'.repeat(51) }).success).toBe(false);
    expect(listRemoteGamesSchema.safeParse({ status: 's'.repeat(51) }).success).toBe(false);
    expect(listRemoteGamesSchema.safeParse({ type: 't'.repeat(50) }).success).toBe(true);
    expect(listRemoteGamesSchema.safeParse({ status: 's'.repeat(50) }).success).toBe(true);
  });
});

// listAllRemoteGamesSchema is currently an alias of listRemoteGamesSchema, so it
// accepts the same query shape. These tests mirror the per-repo schema tests.
describe('listAllRemoteGamesSchema', () => {
  it('accepts an empty query', () => {
    expect(listAllRemoteGamesSchema.safeParse({}).success).toBe(true);
  });

  it('coerces pagination and passes filters through', () => {
    const result = listAllRemoteGamesSchema.safeParse({
      page: '2',
      perPage: '50',
      search: 'rpg',
      type: 'fps',
      status: 'Published',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.page).toBe(2);
    expect(result.data.perPage).toBe(50);
    expect(result.data.search).toBe('rpg');
    expect(result.data.type).toBe('fps');
    expect(result.data.status).toBe('Published');
  });

  it('rejects invalid pagination values', () => {
    expect(listAllRemoteGamesSchema.safeParse({ page: 'abc' }).success).toBe(false);
    expect(listAllRemoteGamesSchema.safeParse({ page: '0' }).success).toBe(false);
    expect(listAllRemoteGamesSchema.safeParse({ perPage: '101' }).success).toBe(false);
  });

  it('limits filter strings', () => {
    expect(listAllRemoteGamesSchema.safeParse({ search: 's'.repeat(256) }).success).toBe(false);
    expect(listAllRemoteGamesSchema.safeParse({ type: 't'.repeat(51) }).success).toBe(false);
    expect(listAllRemoteGamesSchema.safeParse({ status: 's'.repeat(51) }).success).toBe(false);
    expect(listAllRemoteGamesSchema.safeParse({ type: 't'.repeat(50) }).success).toBe(true);
    expect(listAllRemoteGamesSchema.safeParse({ status: 's'.repeat(50) }).success).toBe(true);
  });
});
