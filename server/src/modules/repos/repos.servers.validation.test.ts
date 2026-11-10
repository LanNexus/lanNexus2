import { describe, expect, it } from 'bun:test';
import {
  listRemoteServersSchema,
  repoServerParamsSchema,
  uploadRepoServerSchema,
} from './repos.servers.validation';

describe('uploadRepoServerSchema', () => {
  it('accepts a valid numeric server id', () => {
    const result = uploadRepoServerSchema.safeParse({ serverId: '42' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.serverId).toBe('42');
  });

  it('accepts the largest safe integer id', () => {
    expect(uploadRepoServerSchema.safeParse({ serverId: '2147483647' }).success).toBe(true);
  });

  it('rejects missing, empty, non-numeric, and non-positive server ids', () => {
    const bad = [
      '',
      '0',
      '-1',
      '1.5',
      'srv-1',
      'has space',
      'has/slash',
      'has.dot',
      'has@sign',
      'unicode-émoji',
      '1e3',
      '0x10',
    ];
    for (const serverId of bad) {
      expect(uploadRepoServerSchema.safeParse({ serverId }).success).toBe(false);
    }
    expect(uploadRepoServerSchema.safeParse({}).success).toBe(false);
    expect(uploadRepoServerSchema.safeParse({ serverId: 42 }).success).toBe(false);
  });
});

describe('repoServerParamsSchema', () => {
  it('coerces the repo id and accepts a valid server id', () => {
    const result = repoServerParamsSchema.safeParse({ id: '42', serverId: 'ABC-123_xyz' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.id).toBe(42);
    expect(result.data.serverId).toBe('ABC-123_xyz');
  });

  it('accepts a numeric repo id', () => {
    const result = repoServerParamsSchema.safeParse({ id: 7, serverId: 'srv-1' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.id).toBe(7);
  });

  it('rejects invalid repo ids', () => {
    for (const id of ['abc', '0', '-5', '1.5', '', null, {}]) {
      expect(repoServerParamsSchema.safeParse({ id, serverId: 'srv-1' }).success).toBe(false);
    }
    expect(repoServerParamsSchema.safeParse({ serverId: 'srv-1' }).success).toBe(false);
  });

  it('rejects invalid server ids', () => {
    for (const serverId of ['', 'bad id', 'bad/id', 'a'.repeat(65)]) {
      expect(repoServerParamsSchema.safeParse({ id: '1', serverId }).success).toBe(false);
    }
  });
});

describe('listRemoteServersSchema', () => {
  it('accepts an empty query', () => {
    expect(listRemoteServersSchema.safeParse({}).success).toBe(true);
  });

  it('coerces pagination and passes filters through', () => {
    const result = listRemoteServersSchema.safeParse({
      page: '2',
      perPage: '50',
      search: 'rpg',
      gameId: 'game-1',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.page).toBe(2);
    expect(result.data.perPage).toBe(50);
    expect(result.data.search).toBe('rpg');
    expect(result.data.gameId).toBe('game-1');
  });

  it('rejects invalid pagination values', () => {
    for (const page of ['abc', '0', '-1', '1.5', '']) {
      expect(listRemoteServersSchema.safeParse({ page }).success).toBe(false);
    }
    for (const perPage of ['0', '-1', '1.5', '101']) {
      expect(listRemoteServersSchema.safeParse({ perPage }).success).toBe(false);
    }
  });

  it('accepts perPage of exactly 100', () => {
    expect(listRemoteServersSchema.safeParse({ perPage: '100' }).success).toBe(true);
  });

  it('limits search and gameId lengths', () => {
    expect(listRemoteServersSchema.safeParse({ search: 's'.repeat(255) }).success).toBe(true);
    expect(listRemoteServersSchema.safeParse({ search: 's'.repeat(256) }).success).toBe(false);
    expect(listRemoteServersSchema.safeParse({ gameId: 'g'.repeat(64) }).success).toBe(true);
    expect(listRemoteServersSchema.safeParse({ gameId: 'g'.repeat(65) }).success).toBe(false);
  });

  it('rejects non-string filters', () => {
    expect(listRemoteServersSchema.safeParse({ search: 42 }).success).toBe(false);
    expect(listRemoteServersSchema.safeParse({ gameId: 42 }).success).toBe(false);
  });
});
