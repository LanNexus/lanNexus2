import { describe, expect, it } from 'bun:test';
import type { Game } from '@/db/schema';
import { GameResource } from '@/modules/games/games.resource';

function game(type: string, archive: string | null): Game {
  return {
    id: 'archive-resource', name: 'Archive game', type, archive, platform: 'archive',
    steamGridDbId: null, steamAppId: null, rawgId: null, igdbId: null,
    sourceRepoId: null, sourceGameId: null, description: null,
    icon: null, logo: null, headerImage: null, imageCard: null, heroImage: null,
    status: 'Published', needsKey: false, executable: 'game.exe', executables: ['game.exe'],
    gamedigType: 'valve', queryPort: 27015,
    install: 'await installArchive();', uninstall: 'await removeInstall();',
    play: 'await run(executable);', stop: 'await stop();', query: 'return "query";',
    installBlockly: { blocks: [] }, uninstallBlockly: null, playBlockly: null,
    stopBlockly: null, queryBlockly: null,
    createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01'),
  };
}

describe('archive game serialization', () => {
  it.each(['custom', 'archive', 'Other'])('serializes stored %s as exact Custom without changing the archive, scripts, or source', (type) => {
    const source = game(type, '  /uploads/games/archives/fixture.zip  ');
    const original = structuredClone(source);
    Object.freeze(source);

    const serialized = GameResource.make(source);

    expect(serialized).toEqual({ ...original, type: 'Custom' });
    expect(serialized.archive).toBe(original.archive);
    expect(serialized).not.toHaveProperty('archives');
    expect(source).toEqual(original);
  });

  for (const type of ['custom', 'archive', 'Other']) {
    it.each([null, '', ' \t\r\n '])(`retains stored ${type} when archive is %j`, (archive) => {
      const source = game(type, archive);
      const original = structuredClone(source);
      expect(GameResource.make(source)).toEqual(original);
      expect(source).toEqual(original);
    });
  }
});
