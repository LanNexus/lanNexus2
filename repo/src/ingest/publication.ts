import type { Database } from 'bun:sqlite';
import type { Context } from 'hono';
import { getGameById } from '@/db/games.repository';
import { getServerById } from '@/db/servers.repository';
import { getLatestRevision, type RevisionKind } from '@/db/revisions.repository';
import { ConflictError, NotFoundError, ValidationError } from '@/shared/errors';
import { isValidId } from './paths';

export interface Publication {
  id: string;
  generation: string;
  expectedRevision: number;
}

export function parsePublication(c: Context): Publication {
  const id = c.req.param('id');
  if (!id || !isValidId(id)) throw new NotFoundError('Item not found');
  const generation = c.req.header('X-Repo-Generation');
  const revision = c.req.header('X-Repo-Expected-Revision');
  if (!generation || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(generation)) {
    throw new ValidationError('Invalid repository generation');
  }
  if (!revision || !/^[1-9][0-9]*$/.test(revision) || !Number.isSafeInteger(Number(revision))) {
    throw new ValidationError('Invalid expected revision');
  }
  return { id, generation, expectedRevision: Number(revision) };
}

export function checkPublication(db: Database, kind: RevisionKind, publication: Publication, manifestId: string): void {
  if (!(kind === 'game' ? getGameById(db, publication.id) : getServerById(db, publication.id))) {
    throw new NotFoundError('Item not found');
  }
  if (manifestId !== publication.id) throw new ValidationError('Manifest ID does not match target');
  const latest = getLatestRevision(db, kind, publication.id);
  if (!latest || latest.generation !== publication.generation || latest.revision !== publication.expectedRevision) {
    throw new ConflictError('Generation or latest revision has changed');
  }
}