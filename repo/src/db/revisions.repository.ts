import { randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';

export type RevisionKind = 'game' | 'server';

export interface RevisionRow {
  kind: RevisionKind;
  item_id: string;
  generation: string;
  revision: number;
  sha256: string;
  size: number;
  manifest: string;
  created_at: string;
}

export function listRevisions(db: Database, kind: RevisionKind, itemId: string): RevisionRow[] {
  return db.query(`SELECT kind, item_id, generation, revision, sha256, size, manifest, created_at
    FROM repository_revisions WHERE kind = ? AND item_id = ? ORDER BY revision DESC`)
    .all(kind, itemId) as RevisionRow[];
}

export function getLatestRevision(db: Database, kind: RevisionKind, itemId: string): RevisionRow | null {
  return db.query(`SELECT * FROM repository_revisions WHERE kind = ? AND item_id = ?
    ORDER BY revision DESC LIMIT 1`).get(kind, itemId) as RevisionRow | null;
}

export function getRevision(
  db: Database, kind: RevisionKind, itemId: string, generation: string, revision: number,
): RevisionRow | null {
  return db.query(`SELECT * FROM repository_revisions
    WHERE kind = ? AND item_id = ? AND generation = ? AND revision = ?`)
    .get(kind, itemId, generation, revision) as RevisionRow | null;
}

export function recordRevision(
  db: Database,
  input: { kind: RevisionKind; itemId: string; sha256: string; size: number; manifest: string },
  options: { force?: boolean } = {},
): { revision: RevisionRow; created: boolean } {
  return db.transaction(() => {
    db.query('INSERT OR IGNORE INTO repository_items (kind, item_id, generation) VALUES (?, ?, ?)')
      .run(input.kind, input.itemId, randomUUID());
    const item = db.query('SELECT generation FROM repository_items WHERE kind = ? AND item_id = ?')
      .get(input.kind, input.itemId) as { generation: string };
    const latest = db.query(`SELECT kind, item_id, generation, revision, sha256, size, manifest, created_at
      FROM repository_revisions WHERE kind = ? AND item_id = ? AND generation = ?
      ORDER BY revision DESC LIMIT 1`).get(input.kind, input.itemId, item.generation) as RevisionRow | null;
    if (!options.force && latest?.sha256 === input.sha256) return { revision: latest, created: false };

    const revision = db.query(`INSERT INTO repository_revisions
      (kind, item_id, generation, revision, sha256, size, manifest, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`).get(
      input.kind, input.itemId, item.generation, (latest?.revision ?? 0) + 1,
      input.sha256, input.size, input.manifest, new Date().toISOString(),
    ) as RevisionRow;
    return { revision, created: true };
  })();
}

export function deleteRevisions(db: Database, kind: RevisionKind, itemId: string): void {
  db.query('DELETE FROM repository_items WHERE kind = ? AND item_id = ?').run(kind, itemId);
}