import type { Context } from 'hono';
import type { Database } from 'bun:sqlite';
import type { RevisionKind, RevisionRow } from '@/db/revisions.repository';
import { getGameById } from '@/db/games.repository';
import { getServerById } from '@/db/servers.repository';
import { isValidId } from '@/ingest/paths';
import { revisionSnapshotPath } from '@/ingest/revision-snapshot';
import { NotFoundError, ValidationError } from '@/shared/errors';
import { streamZip } from './games/download';

export function createRevisionsController(db: Database, kind: RevisionKind, zipDirectory: string) {
  function item(c: Context) {
    const id = c.req.param('id');
    if (!id || !isValidId(id)) throw new NotFoundError('Item not found');
    const row = kind === 'game' ? getGameById(db, id) : getServerById(db, id);
    if (!row) throw new NotFoundError('Item not found');
    return row;
  }

  function revision(c: Context): RevisionRow {
    const parent = item(c);
    const generation = c.req.param('generation');
    const value = c.req.param('revision');
    const number = value && /^[1-9]\d*$/.test(value) ? Number(value) : NaN;
    if (!generation || !Number.isSafeInteger(number)) throw new NotFoundError('Revision not found');
    const row = db.query(`SELECT * FROM repository_revisions
      WHERE kind = ? AND item_id = ? AND generation = ? AND revision = ?`)
      .get(kind, parent.id, generation, number) as RevisionRow | null;
    if (!row) throw new NotFoundError('Revision not found');
    return row;
  }

  return {
    list(c: Context) {
      const parent = item(c);
      const before = c.req.query('before');
      const cursor = before === undefined ? Number.MAX_SAFE_INTEGER
        : /^[1-9]\d*$/.test(before) ? Number(before) : NaN;
      if (!Number.isSafeInteger(cursor)) throw new ValidationError('Invalid revision cursor');
      const rows = db.query(`SELECT generation, revision, sha256, size, created_at FROM repository_revisions
        WHERE kind = ? AND item_id = ? AND revision < ? ORDER BY revision DESC LIMIT 101`)
        .all(kind, parent.id, cursor) as RevisionRow[];
      const items = rows.slice(0, 100).map((row) => ({
        generation: row.generation, revision: row.revision, sha256: row.sha256,
        size: row.size, createdAt: row.created_at,
      }));
      c.header('Cache-Control', 'no-store');
      return c.json({ items, nextBefore: rows.length > 100 ? items[items.length - 1]!.revision : null });
    },
    manifest(c: Context) {
      const row = revision(c);
      return c.text(row.manifest, 200, { 'Content-Type': 'application/json; charset=utf-8' });
    },
    download(c: Context) {
      const parent = item(c);
      const row = revision(c);
      return streamZip(c, revisionSnapshotPath(zipDirectory, row.sha256), parent.id, parent.name, row.sha256,
        kind === 'game' ? 'Game' : 'Server');
    },
  };
}