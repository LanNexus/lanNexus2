import { ConflictError } from '@/shared/errors';
import type { PublicationTarget } from './publication';

const activeUploads = new Set<string>();

/** Atomically exclude duplicate synchronous and background uploads in this process. */
export function reserveRepoUpload(repoId: number, targetId: string, kind: 'game' | 'server' = 'game', publication?: PublicationTarget): () => void {
  const key = JSON.stringify([repoId, kind, targetId, publication?.itemId ?? null, publication?.generation ?? null, publication?.expectedLatestRevision ?? null]);
  if (activeUploads.has(key)) {
    throw new ConflictError(`An upload of this ${kind} to this repository is already running`);
  }
  activeUploads.add(key);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeUploads.delete(key);
  };
}
