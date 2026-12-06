import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { migrate } from '@/db/migrate';
import { deleteRevisions, listRevisions, recordRevision } from '@/db/revisions.repository';

describe('repository revision ledger', () => {
  let db: Database;
  const first = { kind: 'game' as const, itemId: 'game-1', sha256: 'first', size: 10, manifest: '{}' };

  beforeEach(() => {
    db = new Database(':memory:');
    db.run('PRAGMA foreign_keys = ON');
    migrate(db);
  });

  afterEach(() => db.close());

  it('records ordered revisions and treats the latest digest as idempotent', () => {
    const original = recordRevision(db, first);
    expect(original.created).toBe(true);
    expect(original.revision.revision).toBe(1);
    expect(recordRevision(db, first)).toEqual({ revision: original.revision, created: false });
    const next = recordRevision(db, { ...first, sha256: 'second' });
    expect(next.revision.revision).toBe(2);
    expect(next.revision.generation).toBe(original.revision.generation);
    expect(listRevisions(db, 'game', first.itemId).map((row) => row.sha256)).toEqual(['second', 'first']);
  });

  it('can promote an identical snapshot as a new revision', () => {
    recordRevision(db, first);
    expect(recordRevision(db, first, { force: true }).revision.revision).toBe(2);
  });

  it('rolls back revision registration with the enclosing catalog transaction', () => {
    expect(() => db.transaction(() => {
      recordRevision(db, first);
      throw new Error('catalog update failed');
    })()).toThrow('catalog update failed');
    expect(listRevisions(db, 'game', first.itemId)).toEqual([]);
    expect(db.query('SELECT count(*) AS count FROM repository_items').get()).toEqual({ count: 0 });
  });

  it('isolates kinds and assigns a new generation after deletion', () => {
    const original = recordRevision(db, first).revision;
    recordRevision(db, { ...first, kind: 'server' });
    deleteRevisions(db, 'game', first.itemId);
    expect(listRevisions(db, 'game', first.itemId)).toEqual([]);
    expect(listRevisions(db, 'server', first.itemId)).toHaveLength(1);
    const recreated = recordRevision(db, first).revision;
    expect(recreated.revision).toBe(1);
    expect(recreated.generation).not.toBe(original.generation);
  });

  it('migrates a populated version 2 database without inventing snapshots', () => {
    db.run('DROP TABLE repository_revisions');
    db.run('DROP TABLE repository_items');
    db.run('PRAGMA user_version = 2');
    db.query(`INSERT INTO servers
      (id, name, manifest, sha256, size, updated_at, created_at, ingested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run('1', 'Existing', '{}', 'digest', 12, 'now', 'now', 'now');

    migrate(db);
    migrate(db);

    expect(db.query('SELECT name, sha256 FROM servers WHERE id = ?').get('1'))
      .toEqual({ name: 'Existing', sha256: 'digest' });
    expect(listRevisions(db, 'server', '1')).toEqual([]);
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 3 });
  });
});