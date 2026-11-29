import { lstat } from 'node:fs/promises';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { db } from '@/db/client';
import { libraryFiles } from '@/db/schema';
import { hashLibraryFile, libraryFilePath, retainLibraryFile } from '@/modules/library-files/library-files.storage';
import { logger } from '@/shared/utils/logger';

export async function backfillLibraryFileHashes(signal: AbortSignal): Promise<void> {
  let lastId = 0;
  while (!signal.aborted) {
    const files = db.select({
      id: libraryFiles.id,
      storedFilename: libraryFiles.storedFilename,
      size: libraryFiles.size,
    }).from(libraryFiles)
      .where(and(gt(libraryFiles.id, lastId), isNull(libraryFiles.sha1)))
      .orderBy(asc(libraryFiles.id)).limit(100).all();
    if (files.length === 0) return;

    for (const file of files) {
      if (signal.aborted) return;
      lastId = file.id;
      const filePath = libraryFilePath(file.storedFilename);
      const release = filePath ? retainLibraryFile(filePath) : undefined;
      try {
        if (!filePath) throw new Error('Invalid stored filename');
        const stat = await lstat(filePath);
        if (!stat.isFile() || stat.size !== file.size) throw new Error('Stored ZIP is not a regular file of the expected size');
        const sha1 = await hashLibraryFile(filePath, signal);
        signal.throwIfAborted();
        // A replacement may have committed while this ZIP was being read.
        db.update(libraryFiles).set({ sha1 }).where(and(
          eq(libraryFiles.id, file.id),
          eq(libraryFiles.storedFilename, file.storedFilename),
          isNull(libraryFiles.sha1),
        )).run();
      } catch (error) {
        if (!signal.aborted) logger.warn('Could not backfill library file SHA-1', { id: file.id, error: String(error) });
      } finally {
        await release?.();
      }
    }
  }
}
