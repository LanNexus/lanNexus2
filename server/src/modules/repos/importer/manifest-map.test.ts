import { describe, expect, it } from 'bun:test';
import { buildGameInsert, repoManifestSchema } from './manifest-map';
import type { ExtractedMaps } from './manifest-map';

function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'remote-game',
    name: 'Remote Game',
    type: 'fps',
    ...overrides,
  };
}

describe('repoManifestSchema', () => {
  it('preserves platforms and defaults legacy imports to archive', () => {
    const extracted: ExtractedMaps = { images: new Map(), archives: new Map() };
    const source = { repoId: 1, newId: 'new-game' };
    for (const platform of ['steam', 'archive'] as const) {
      const manifest = repoManifestSchema.parse(baseManifest({ platform }));
      expect(buildGameInsert(manifest, extracted, source).platform).toBe(platform);
    }
    expect(buildGameInsert(repoManifestSchema.parse(baseManifest()), extracted, source).platform).toBe('archive');
    expect(repoManifestSchema.safeParse(baseManifest({ platform: 'other' })).success).toBe(false);
    expect(repoManifestSchema.safeParse(baseManifest({ platform: null })).success).toBe(false);
  });

  it.each(['Steam', 'ARCHIVE', 'custom', '', null, 1])('rejects invalid platform %j rather than silently defaulting', (platform) => {
    expect(repoManifestSchema.safeParse(baseManifest({ platform })).success).toBe(false);
  });
  it('accepts a minimal manifest', () => {
    const result = repoManifestSchema.safeParse(baseManifest());
    expect(result.success).toBe(true);
  });

  it('rejects a manifest without id', () => {
    expect(repoManifestSchema.safeParse({ name: 'Game', type: 'fps' }).success).toBe(false);
  });

  it('rejects a manifest without name', () => {
    expect(repoManifestSchema.safeParse({ id: 'game-1', type: 'fps' }).success).toBe(false);
  });

  it('rejects a manifest without type', () => {
    expect(repoManifestSchema.safeParse({ id: 'game-1', name: 'Game' }).success).toBe(false);
  });

  it('accepts ids with letters, digits, underscores, and dashes', () => {
    const result = repoManifestSchema.safeParse(
      baseManifest({ id: 'ABC-123_xyz' }),
    );
    expect(result.success).toBe(true);
  });

  it('accepts an id of exactly 64 characters', () => {
    const result = repoManifestSchema.safeParse(baseManifest({ id: 'a'.repeat(64) }));
    expect(result.success).toBe(true);
  });

  it('rejects invalid ids', () => {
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
    for (const id of bad) {
      expect(repoManifestSchema.safeParse(baseManifest({ id })).success).toBe(false);
    }
  });

  it('enforces field length limits', () => {
    const oversized: Array<[string, unknown]> = [
      ['name', 'n'.repeat(256)],
      ['type', 't'.repeat(51)],
      ['description', 'd'.repeat(16_001)],
      ['icon', 'i'.repeat(2001)],
      ['logo', 'l'.repeat(2001)],
      ['headerImage', 'h'.repeat(2001)],
      ['imageCard', 'c'.repeat(2001)],
      ['heroImage', 'r'.repeat(2001)],
      ['executable', 'e'.repeat(256)],
      ['executables', ['e'.repeat(256)]],
      ['install', 's'.repeat(16_001)],
      ['join', 's'.repeat(16_001)],
      ['steamAppId', '1'.repeat(51)],
      ['rawgId', '2'.repeat(51)],
      ['igdbId', 'i'.repeat(51)],
      ['steamGridDbId', '3'.repeat(51)],
      ['archive', 'a'.repeat(2001)],
      ['status', 's'.repeat(51)],
    ];
    for (const [field, value] of oversized) {
      expect(repoManifestSchema.safeParse(baseManifest({ [field]: value })).success).toBe(false);
    }
  });

  it('accepts fields at their length limits', () => {
    const boundaries: Array<[string, unknown]> = [
      ['name', 'n'.repeat(255)],
      ['type', 't'.repeat(50)],
      ['description', 'd'.repeat(16_000)],
      ['icon', 'i'.repeat(2000)],
      ['install', 's'.repeat(16_000)],
      ['join', 's'.repeat(16_000)],
      ['executable', 'e'.repeat(255)],
      ['steamAppId', '1'.repeat(50)],
      ['igdbId', 'i'.repeat(50)],
      ['archive', 'a'.repeat(2000)],
      ['status', 's'.repeat(50)],
    ];
    for (const [field, value] of boundaries) {
      expect(repoManifestSchema.safeParse(baseManifest({ [field]: value })).success).toBe(true);
    }
  });

  it('rejects wrong field types', () => {
    const badTypes: Array<[string, unknown]> = [
      ['needsKey', 'yes'],
      ['status', 5],
      ['icon', 42],
      ['executables', 'game.exe'],
      ['executables', [1, 2]],
      ['install', 7],
      ['installBlockly', 'workspace'],
      ['join', 7],
      ['joinBlockly', 'workspace'],
      ['joinBlockly', []],
    ];
    for (const [field, value] of badTypes) {
      expect(repoManifestSchema.safeParse(baseManifest({ [field]: value })).success).toBe(false);
    }
  });

  it('allows null and absent optional fields', () => {
    const parsed = repoManifestSchema.parse(
      baseManifest({
        description: null,
        icon: null,
        install: null,
        executables: null,
        installBlockly: null,
      }),
    );
    expect(parsed.description).toBeNull();
    expect(parsed.icon).toBeNull();
    expect(parsed.install).toBeNull();
    expect(parsed.executables).toBeNull();
    expect(parsed.installBlockly).toBeNull();
    expect(parsed.logo).toBeUndefined();
    expect(parsed.needsKey).toBeUndefined();
  });

  it('passes unknown fields through', () => {
    const extra = { futureField: { nested: [1, 2, 3] }, anotherNewField: 42 };
    const result = repoManifestSchema.safeParse(baseManifest(extra));
    expect(result.success).toBe(true);
    if (!result.success) return;
    const data = result.data as Record<string, unknown>;
    expect(data.futureField).toEqual({ nested: [1, 2, 3] });
    expect(data.anotherNewField).toBe(42);
  });
});

describe('buildGameInsert', () => {
  it('preserves Join independently and defaults old or cleared manifests to null', () => {
    const files: ExtractedMaps = { images: new Map(), archives: new Map() };
    const pair = { join: 'join();', joinBlockly: { blocks: { blocks: [] } } };
    const source = { repoId: 7, newId: 'join-copy' };
    expect(buildGameInsert(repoManifestSchema.parse(baseManifest({ play: 'play();', ...pair })), files, source))
      .toMatchObject({ play: 'play();', ...pair, sourceRepoId: 7, sourceGameId: 'remote-game', id: 'join-copy' });
    for (const fields of [{}, { join: null, joinBlockly: null }]) {
      expect(buildGameInsert(repoManifestSchema.parse(baseManifest({ play: 'play();', ...fields })), files, source))
        .toMatchObject({ play: 'play();', join: null, joinBlockly: null });
    }
    expect(buildGameInsert(repoManifestSchema.parse(baseManifest({ join: '', joinBlockly: {} })), files, source))
      .toMatchObject({ join: '', joinBlockly: {} });
  });

  const extracted: ExtractedMaps = {
    images: new Map([
      ['images/icon.png', '/uploads/games/new-icon.png'],
      ['images/logo.png', '/uploads/games/new-logo.png'],
      ['images/hero.jpg', '/uploads/games/new-hero.jpg'],
    ]),
    archives: new Map([['archive/game.zip', '/uploads/games/archives/new-game.zip']]),
  };

  it.each([undefined, 'archive', 'steam'])('imports platform %s independently of type and provider IDs', (platform) => {
    const manifest = repoManifestSchema.parse(baseManifest({
      type: 'custom', steamAppId: '730', ...(platform === undefined ? {} : { platform }),
    }));
    const insert = buildGameInsert(manifest, extracted, { repoId: 7, newId: 'platform-copy' });
    expect(insert).toMatchObject({ platform: platform ?? 'archive', type: 'custom', steamAppId: '730' });
  });

  it('maps a validated manifest onto a fresh local row', () => {
    const manifest = repoManifestSchema.parse(
      baseManifest({
        description: 'Imported',
        needsKey: true,
        status: 'Published',
        icon: 'images/icon.png',
        logo: 'images/logo.png',
        heroImage: 'images/hero.jpg',
        executable: 'run.exe',
        executables: ['run.exe', 'helper.exe'],
        steamAppId: '123',
        rawgId: 'rawg-1',
        igdbId: 'igdb-1',
        steamGridDbId: 'sgdb-1',
        archive: 'archive/game.zip',
        gamedigType: 'minecraft',
        queryPort: 25565,
        install: 'echo install',
        uninstall: 'echo uninstall',
        play: 'echo play',
        stop: 'echo stop',
        query: 'echo query',
        installBlockly: { blocks: [] },
        uninstallBlockly: { blocks: [] },
        playBlockly: { blocks: [] },
        stopBlockly: { blocks: [] },
        queryBlockly: { blocks: [] },
      }),
    );

    const insert = buildGameInsert(manifest, extracted, {
      repoId: 7,
      newId: 'fresh-local-id',
    });

    expect(insert.id).toBe('fresh-local-id');
    expect(insert.id).not.toBe(manifest.id);
    expect(insert.sourceRepoId).toBe(7);
    expect(insert.sourceGameId).toBe('remote-game');
    expect(insert.name).toBe('Remote Game');
    expect(insert.type).toBe('fps');
    expect(insert.description).toBe('Imported');
    expect(insert.status).toBe('Published');
    expect(insert.needsKey).toBe(true);
    expect(insert.executable).toBe('run.exe');
    expect(insert.executables).toEqual(['run.exe', 'helper.exe']);
    expect(insert.icon).toBe('/uploads/games/new-icon.png');
    expect(insert.logo).toBe('/uploads/games/new-logo.png');
    expect(insert.headerImage).toBeNull();
    expect(insert.imageCard).toBeNull();
    expect(insert.heroImage).toBe('/uploads/games/new-hero.jpg');
    expect(insert.archive).toBe('/uploads/games/archives/new-game.zip');
    expect(insert.steamAppId).toBe('123');
    expect(insert.rawgId).toBe('rawg-1');
    expect(insert.igdbId).toBe('igdb-1');
    expect(insert.steamGridDbId).toBe('sgdb-1');
    expect(insert.gamedigType).toBe('minecraft');
    expect(insert.queryPort).toBe(25565);
    expect(insert.install).toBe('echo install');
    expect(insert.uninstall).toBe('echo uninstall');
    expect(insert.play).toBe('echo play');
    expect(insert.stop).toBe('echo stop');
    expect(insert.query).toBe('echo query');
    expect(insert.installBlockly).toEqual({ blocks: [] });
    expect(insert.uninstallBlockly).toEqual({ blocks: [] });
    expect(insert.playBlockly).toEqual({ blocks: [] });
    expect(insert.stopBlockly).toEqual({ blocks: [] });
    expect(insert.queryBlockly).toEqual({ blocks: [] });
  });

  it('does not trust pinned provenance supplied by a manifest', () => {
    const manifest = repoManifestSchema.parse(baseManifest({
      sourceRepoGeneration: 'untrusted', sourceRevision: 7, sourceRevisionDigest: 'untrusted',
    }));
    const insert = buildGameInsert(manifest, extracted, { repoId: 7, newId: 'local-copy' });
    expect(insert).toMatchObject({ sourceRepoId: 7, sourceGameId: 'remote-game' });
    expect(insert).not.toHaveProperty('sourceRepoGeneration');
    expect(insert).not.toHaveProperty('sourceRevision');
    expect(insert).not.toHaveProperty('sourceRevisionDigest');
  });

  it('defaults status to Draft when absent', () => {
    const manifest = repoManifestSchema.parse(baseManifest());
    const insert = buildGameInsert(manifest, extracted, { repoId: 1, newId: 'id-1' });
    expect(insert.status).toBe('Draft');
  });

  it('defaults status to Draft when blank', () => {
    const manifest = repoManifestSchema.parse(baseManifest({ status: '' }));
    const insert = buildGameInsert(manifest, extracted, { repoId: 1, newId: 'id-2' });
    expect(insert.status).toBe('Draft');
  });

  it('keeps an explicit status', () => {
    const manifest = repoManifestSchema.parse(baseManifest({ status: 'Archived' }));
    const insert = buildGameInsert(manifest, extracted, { repoId: 1, newId: 'id-3' });
    expect(insert.status).toBe('Archived');
  });

  it('nulls image fields whose files were not extracted', () => {
    const manifest = repoManifestSchema.parse(
      baseManifest({
        icon: 'images/missing.png',
        logo: '',
        heroImage: 'images/logo.png',
      }),
    );
    const insert = buildGameInsert(manifest, extracted, { repoId: 1, newId: 'id-4' });
    expect(insert.icon).toBeNull();
    expect(insert.logo).toBeNull();
    expect(insert.heroImage).toBe('/uploads/games/new-logo.png');
  });

  it('nulls the archive when it was not extracted', () => {
    const manifest = repoManifestSchema.parse(
      baseManifest({ archive: 'archive/missing.zip' }),
    );
    const insert = buildGameInsert(manifest, extracted, { repoId: 1, newId: 'id-5' });
    expect(insert.archive).toBeNull();
  });

  it('defaults optional scalars, arrays, and needsKey', () => {
    const manifest = repoManifestSchema.parse(baseManifest());
    const insert = buildGameInsert(manifest, extracted, { repoId: 1, newId: 'id-6' });
    expect(insert.description).toBeNull();
    expect(insert.needsKey).toBe(false);
    expect(insert.executable).toBeNull();
    expect(insert.executables).toBeNull();
    expect(insert.steamAppId).toBeNull();
    expect(insert.rawgId).toBeNull();
    expect(insert.igdbId).toBeNull();
    expect(insert.steamGridDbId).toBeNull();
    expect(insert.gamedigType).toBeNull();
    expect(insert.queryPort).toBeNull();
    expect(insert.install).toBeNull();
    expect(insert.uninstall).toBeNull();
    expect(insert.play).toBeNull();
    expect(insert.stop).toBeNull();
    expect(insert.query).toBeNull();
    expect(insert.icon).toBeNull();
    expect(insert.logo).toBeNull();
    expect(insert.headerImage).toBeNull();
    expect(insert.imageCard).toBeNull();
    expect(insert.heroImage).toBeNull();
    expect(insert.archive).toBeNull();
    expect(insert.installBlockly).toBeNull();
    expect(insert.uninstallBlockly).toBeNull();
    expect(insert.playBlockly).toBeNull();
    expect(insert.stopBlockly).toBeNull();
    expect(insert.queryBlockly).toBeNull();
  });

  it('maps an explicit igdbId and treats null as absent', () => {
    const withId = repoManifestSchema.parse(baseManifest({ igdbId: 'igdb-42' }));
    const withIdInsert = buildGameInsert(withId, extracted, { repoId: 1, newId: 'id-igdb-1' });
    expect(withIdInsert.igdbId).toBe('igdb-42');

    const explicitNull = repoManifestSchema.parse(baseManifest({ igdbId: null }));
    const nullInsert = buildGameInsert(explicitNull, extracted, { repoId: 1, newId: 'id-igdb-2' });
    expect(nullInsert.igdbId).toBeNull();
  });
});
