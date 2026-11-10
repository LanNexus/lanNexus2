import { describe, expect, it } from 'bun:test';
import { remoteServerId, remoteServerManifestSchema } from './servers.manifest-map';

describe('remoteServerManifestSchema', () => {
  it('accepts a string id and a name', () => {
    const result = remoteServerManifestSchema.safeParse({ id: 'srv-1', name: 'Remote Server' });
    expect(result.success).toBe(true);
  });

  it('accepts a raw integer id from older repos', () => {
    const result = remoteServerManifestSchema.safeParse({ id: 7, name: 'Remote Server' });
    expect(result.success).toBe(true);
  });

  it('preserves extra manifest fields', () => {
    const result = remoteServerManifestSchema.safeParse({
      id: 'srv-1',
      name: 'Remote Server',
      gameId: 'game-1',
      archive_filename: 'archive/server-archive.zip',
      configs: [],
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.gameId).toBe('game-1');
  });

  it('rejects a missing id or name', () => {
    expect(remoteServerManifestSchema.safeParse({ name: 'Remote Server' }).success).toBe(false);
    expect(remoteServerManifestSchema.safeParse({ id: 'srv-1' }).success).toBe(false);
    expect(remoteServerManifestSchema.safeParse({}).success).toBe(false);
  });

  it('rejects an empty name and an over-long name', () => {
    expect(remoteServerManifestSchema.safeParse({ id: 'srv-1', name: '' }).success).toBe(false);
    expect(
      remoteServerManifestSchema.safeParse({ id: 'srv-1', name: 'n'.repeat(256) }).success,
    ).toBe(false);
  });
});

describe('remoteServerId', () => {
  it('returns a string id unchanged', () => {
    expect(remoteServerId({ id: 'srv-1', name: 'Remote Server' })).toBe('srv-1');
  });

  it('normalizes an integer id to a string', () => {
    expect(remoteServerId({ id: 7, name: 'Remote Server' })).toBe('7');
  });
});
