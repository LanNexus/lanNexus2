import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { eq } from 'drizzle-orm';
import AdmZip from 'adm-zip';
import { games } from '@/db/schema/games';
import { createGameSchema, updateGameSchema } from '@/modules/games/games.validation';
import { GameResource } from '@/modules/games/games.resource';
import { exportGame } from '@/modules/games/games.export';
import { buildGameInsert, repoManifestSchema } from '@/modules/repos/importer/manifest-map';
import { bufferZip } from '@/shared/utils/zip-export.test-helper';
import { parseManifest } from '../../repo/src/ingest/manifest';
import type { Game as ClientGame, createGame, updateGame } from '../../client/src/api/games';
import type { SerializedGame } from '@/ws/events';

async function migratedDatabase() {
  const directory = new URL('../src/db/migrations/', import.meta.url);
  const journal = await Bun.file(new URL('meta/_journal.json', directory)).json() as { entries: { tag: string }[] };
  const sqlite = new Database(':memory:');
  try {
    for (const { tag } of journal.entries) {
      sqlite.exec(await Bun.file(new URL(`${tag}.sql`, directory)).text());
      const columns = sqlite.query<{ name: string }, []>('PRAGMA table_info(games)').all();
      if (columns.length && !columns.some(({ name }) => name === 'join')) {
        sqlite.run(`INSERT OR IGNORE INTO games (id, name, type, play, created_at, updated_at)
          VALUES ('legacy-game', 'Legacy game', 'FPS', 'play();', 1, 1)`);
      }
    }
    return { sqlite, db: drizzle(sqlite) };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

test('Join migration leaves old games null and PATCH distinguishes omission from clear', async () => {
  const { sqlite, db } = await migratedDatabase();
  try {
    expect(sqlite.query('SELECT "join", join_blockly, play FROM games WHERE id = ?').get('legacy-game'))
      .toEqual({ join: null, join_blockly: null, play: 'play();' });
    const workspace = { blocks: { blocks: [{ type: 'run', id: 'join-run' }] } };
    const input = createGameSchema.parse({ name: 'New game', type: 'FPS', join: 'join();', joinBlockly: workspace });
    db.insert(games).values({ id: 'new-game', ...input }).run();
    db.update(games).set(updateGameSchema.parse({ name: 'Renamed' })).where(eq(games.id, 'new-game')).run();
    expect(db.select().from(games).where(eq(games.id, 'new-game')).get())
      .toMatchObject({ name: 'Renamed', join: 'join();', joinBlockly: workspace });
    db.update(games).set(updateGameSchema.parse({ join: null, joinBlockly: null })).where(eq(games.id, 'new-game')).run();
    expect(db.select().from(games).where(eq(games.id, 'new-game')).get())
      .toMatchObject({ join: null, joinBlockly: null });
    const columns = sqlite.query<{ name: string }, []>('PRAGMA table_info(servers)').all();
    expect(columns.some(({ name }) => name === 'join' || name === 'join_blockly')).toBe(false);
  } finally {
    sqlite.close();
  }
});

test('Join survives game ZIP export, repo manifest parsing, and fresh local import', async () => {
  const { sqlite, db } = await migratedDatabase();
  try {
    const pair = { join: 'await run(executable, { connect: gameServerIp });', joinBlockly: { blocks: { blocks: [] } } };
    const source = db.insert(games).values({ id: 'export-game', name: 'Export game', type: 'FPS', play: 'play();', ...pair }).returning().get();
    expect(source).toBeDefined();
    if (!source) throw new Error('Missing source game');
    const { buffer } = await bufferZip(exportGame(source));
    const entry = new AdmZip(buffer).getEntry('manifest.json');
    expect(entry).not.toBeNull();
    if (!entry) throw new Error('Missing exported manifest');
    const remote = parseManifest(entry.getData());
    expect(remote).toMatchObject(pair);
    const insert = buildGameInsert(repoManifestSchema.parse(remote), { images: new Map(), archives: new Map() }, { repoId: 7, newId: 'import-game' });
    const imported = db.insert(games).values(insert).returning().get();
    expect(imported).toMatchObject({ id: 'import-game', sourceGameId: source.id, sourceRepoId: 7, play: 'play();', ...pair });
    if (!imported) throw new Error('Missing imported game');
    const serialized: SerializedGame = new GameResource(imported).toArray();
    const clientPair: Pick<ClientGame, 'join' | 'joinBlockly'> = serialized;
    const createInput: Parameters<typeof createGame>[0] = clientPair;
    const patchInput: Parameters<typeof updateGame>[1] = { join: null, joinBlockly: null };
    expect(createInput).toMatchObject(pair);
    expect(patchInput).toEqual({ join: null, joinBlockly: null });
    expect(serialized).toMatchObject(pair);
  } finally {
    sqlite.close();
  }
});