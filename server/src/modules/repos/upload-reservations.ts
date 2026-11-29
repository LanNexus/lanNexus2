import { ConflictError } from '@/shared/errors';

const activeUploads = new Set<string>();

/** Atomically exclude duplicate synchronous and background uploads in this process. */
export function reserveRepoUpload(repoId: number, targetId: string, kind: 'game' | 'server' = 'game'): () => void {
  const key = `${repoId}:${kind}:${targetId}`;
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
