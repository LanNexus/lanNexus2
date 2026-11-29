import path from 'node:path';
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { APP_ROOT } from '@/config';
import { logger } from '@/shared/utils/logger';

/** Path-only helpers: importing bundle schemas/planners must not mutate storage. */
export const LIBRARY_FILES_DIR = path.join(APP_ROOT, 'data', 'library-files');

export function libraryFilePath(filename: string): string | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.zip$(?![\s\S])/.test(filename)) return null;
  return path.join(LIBRARY_FILES_DIR, filename);
}

export async function hashLibraryFile(filePath: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const hash = new Bun.CryptoHasher('sha1');
  for await (const chunk of createReadStream(filePath, { signal })) {
    hash.update(chunk);
  }
  signal?.throwIfAborted();
  return hash.digest('hex');
}

const readers = new Map<string, { count: number; retired: boolean }>();

/** Pin immutable ZIPs before yielding so an in-flight export or download keeps its snapshot. */
export function retainLibraryFile(path: string): () => Promise<void> {
  const entry = readers.get(path) ?? { count: 0, retired: false };
  readers.set(path, entry);
  entry.count++;
  return async () => {
    if (--entry.count !== 0) return;
    readers.delete(path);
    if (entry.retired) await retireLibraryFile(path);
  };
}

export async function retireLibraryFile(path: string): Promise<void> {
  const entry = readers.get(path);
  if (entry) {
    entry.retired = true;
    return;
  }
  await rm(path, { force: true }).catch(error => {
    logger.warn('Could not remove retired library ZIP', { path, error: String(error) });
  });
}
