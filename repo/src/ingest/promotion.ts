import type { Database } from 'bun:sqlite';
import { getGameById } from '@/db/games.repository';
import { getServerById } from '@/db/servers.repository';
import { getLatestRevision, getRevision, type RevisionKind, type RevisionRow } from '@/db/revisions.repository';
import { ConflictError, NotFoundError, ValidationError } from '@/shared/errors';
import { isValidId } from './paths';

export interface Promotion {
  id: string;
  generation: string;
  revision: number;
  expectedLatestRevision: number;
  target: RevisionRow;
}

export function resolvePromotion(
  db: Database, kind: RevisionKind, id: string, generation: string, revision: number,
  expectedLatestRevision: number,
): Promotion {
  if (!isValidId(id) || !(kind === 'game' ? getGameById(db, id) : getServerById(db, id))) {
    throw new NotFoundError('Item not found');
  }
  if (!Number.isSafeInteger(revision) || revision < 1) throw new NotFoundError('Revision not found');
  if (!Number.isSafeInteger(expectedLatestRevision) || expectedLatestRevision < 1) {
    throw new ValidationError('Invalid expected latest revision');
  }
  const latest = getLatestRevision(db, kind, id);
  if (latest && latest.generation !== generation) throw new ConflictError('Generation has changed');
  const target = getRevision(db, kind, id, generation, revision);
  if (!target) throw new NotFoundError('Revision not found');
  return { id, generation, revision, expectedLatestRevision, target };
}

export function checkPromotion(
  db: Database, kind: RevisionKind, promotion: Promotion, id: string, sha256: string, size: number,
): void {
  const current = resolvePromotion(db, kind, promotion.id, promotion.generation, promotion.revision,
    promotion.expectedLatestRevision);
  const latest = getLatestRevision(db, kind, promotion.id);
  if (latest?.revision !== promotion.expectedLatestRevision) throw new ConflictError('Latest revision has changed');
  if (id !== promotion.id || sha256 !== promotion.target.sha256 || size !== promotion.target.size
    || current.target.sha256 !== promotion.target.sha256 || current.target.size !== promotion.target.size) {
    throw new ValidationError('Snapshot does not match the selected revision');
  }
}