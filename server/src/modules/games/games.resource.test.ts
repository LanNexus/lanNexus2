import { describe, expect, it } from 'bun:test';
import type { Game } from '@/db/schema';
import { GameResource } from '@/modules/games/games.resource';
import type { SerializedGame } from '@/ws/events';

function game(type: string, archive: string | null): Game {
  return {
    id: 'archive-resource', name: 'Archive game', type, archive, platform: 'archive',
    steamGridDbId: null, steamAppId: null, rawgId: null, igdbId: null,
    sourceRepoId: null, sourceGameId: null, sourceRepoGeneration: null,
    sourceRevision: null, sourceRevisionDigest: null, description: null,
    icon: null, logo: null, headerImage: null, imageCard: null, heroImage: null,
    status: 'Published', needsKey: false, executable: 'game.exe', executables: ['game.exe'],
    gamedigType: 'valve', queryPort: 27015,
    install: 'await installArchive();', uninstall: 'await removeInstall();',
    play: 'await run(executable);', stop: 'await stop();', query: 'return "query";',
    join: null, joinBlockly: null, prePlay: null, prePlayBlockly: null,
    installBlockly: { blocks: [] }, uninstallBlockly: null, playBlockly: null,
    stopBlockly: null, queryBlockly: null,
    createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01'),
  };
}

describe('archive game serialization', () => {
  it('composes runtime launches but preserves raw authoring commands and workspaces', () => {
    const source = game('FPS', null);
    source.prePlay = 'let playerName = "player";';
    source.prePlayBlockly = { blocks: { blocks: [] } };
    source.join = 'await run(executable, { connect: gameServerIp });';
    const original = structuredClone(source);
    const response: SerializedGame = new GameResource(source).toArray();
    expect(response.play).toBe(`${source.prePlay}\n;\n{\n${source.play}\n}\n`);
    expect(response.join).toBe(`${source.prePlay}\n;\n{\n${source.join}\n}\n`);
    expect(response.playCommand).toBe(source.play);
    expect(response.joinCommand).toBe(source.join);
    expect(response.prePlayBlockly).toEqual(source.prePlayBlockly);
    expect(source).toEqual(original);
  });

  it('preserves nullable and populated provenance in the API and WebSocket contract', () => {
    const source = game('FPS', null);
    const legacy: SerializedGame = new GameResource(source).toArray();
    expect(legacy).toMatchObject({ sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null });
    Object.assign(source, { sourceRepoGeneration: 'generation', sourceRevision: 7, sourceRevisionDigest: 'digest' });
    const serialized: SerializedGame = new GameResource(source).toArray();
    expect(serialized).toMatchObject({ sourceRepoGeneration: 'generation', sourceRevision: 7, sourceRevisionDigest: 'digest' });
  });

  it('exposes Join independently in the API and WebSocket game contract', () => {
    const source = game('FPS', null);
    source.join = 'await run(executable, { connect: gameServerIp });';
    source.joinBlockly = { blocks: { blocks: [] } };
    const serialized: SerializedGame = new GameResource(source).toArray();
    expect(serialized.join).toBe(source.join);
    expect(serialized.joinBlockly).toEqual(source.joinBlockly);
    expect(serialized.play).toBe(source.play);
    expect(GameResource.make(game('FPS', null))).toMatchObject({ join: null, joinBlockly: null });
  });

  it.each(['FPS', 'custom', 'archive', 'Other', 'Legacy Arena', ''])('serializes stored %s as exact Custom without changing the archive, scripts, or source', (type) => {
    const source = game(type, '  /uploads/games/archives/fixture.zip  ');
    const original = structuredClone(source);
    Object.freeze(source);

    const serialized = GameResource.make(source);

    expect(serialized).toEqual({ ...original, type: 'Custom', storedType: type, playCommand: original.play, joinCommand: original.join });
    expect(serialized.archive).toBe(original.archive);
    expect(serialized).not.toHaveProperty('archives');
    expect(source).toEqual(original);
  });

  for (const type of ['FPS', 'custom', 'archive', 'Other', 'Legacy Arena', '']) {
    it.each([null, '', ' \t\r\n '])(`retains stored ${type} when archive is %j`, (archive) => {
      const source = game(type, archive);
      const original = structuredClone(source);
      expect(GameResource.make(source)).toEqual({ ...original, storedType: type, playCommand: original.play, joinCommand: original.join });
      expect(source).toEqual(original);
    });
  }

  it('reveals the original classification again after removing an archive', () => {
    const source = game('FPS', '/uploads/games/archives/fixture.zip');
    expect(GameResource.make(source)).toMatchObject({ type: 'Custom', storedType: 'FPS' });
    source.archive = null;
    expect(GameResource.make(source)).toMatchObject({ type: 'FPS', storedType: 'FPS', archive: null });
  });
});
