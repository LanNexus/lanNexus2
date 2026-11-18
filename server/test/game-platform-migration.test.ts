import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';

test('upgrading existing games defaults to archive and preserves their unrelated metadata', async () => {
  const directory = new URL('../src/db/migrations/', import.meta.url);
  const journal = await Bun.file(new URL('meta/_journal.json', directory)).json() as { entries: { tag: string }[] };
  const db = new Database(':memory:');
  let seeded = false;
  try {
    for (const { tag } of journal.entries) {
      db.exec(await Bun.file(new URL(`${tag}.sql`, directory)).text());
      const columns = db.query<{ name: string }, []>('PRAGMA table_info(games)').all();
      if (!seeded && columns.length && !columns.some(({ name }) => name === 'platform')) {
        // Insert through the old schema, before the platform migration exists.
        db.run(`INSERT INTO games (id, name, type, steam_app_id, created_at, updated_at)
          VALUES ('legacy-game', 'Existing game', 'custom', '730', 1, 1)`);
        seeded = true;
      }
    }
    expect(seeded).toBe(true);
    expect(db.query('SELECT platform, type, steam_app_id FROM games WHERE id = ?').get('legacy-game'))
      .toEqual({ platform: 'archive', type: 'custom', steam_app_id: '730' });
  } finally {
    db.close();
  }
});
