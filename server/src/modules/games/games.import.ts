import { stat, rm } from 'node:fs/promises';
import type { Request } from 'express';
import { db } from '@/db/client';
import { games, type Game } from '@/db/schema';
import { env } from '@/config';
import { BadRequestError, ValidationError } from '@/shared/errors';
import { acquireTransferLease, assertTransferLease, type TransferLease } from '@/shared/utils/transfer-admission';
import { commitIngestion, getIngestionLease, getIngestionSignal } from '@/middleware/ingestion';
import { extractRepoZip } from '@/modules/repos/importer/zip-extract';
import { buildGameInsert, repoManifestSchema, type RepoManifest } from '@/modules/repos/importer/manifest-map';
import { assertLibraryFilesMatch, insertLibraryFiles, validateExtractedLibraryFiles, type LibraryFilesBundle } from '@/modules/library-files/library-files.bundle';
import { withResolvedLibraryFiles } from '@/modules/library-files/library-files.import';
import { retireLibraryFile } from '@/modules/library-files/library-files.storage';
import { ARTWORK_FIELDS, downloadArtwork } from './artwork-storage';
import { GameResource } from './games.resource';
import { broadcast } from '@/ws';

export interface ImportGameOptions {
  sourceRepoId?: number;
  endpointManifest?: RepoManifest;
  expectedLibraryFiles?: LibraryFilesBundle;
  signal?: AbortSignal;
  lease?: TransferLease;
}

/** Caller owns the outer ZIP. Direct imports reuse the existing 64 GiB repo outer cap. */
export async function importGameFromPath(filePath: string, options: ImportGameOptions = {}): Promise<Game> {
  const lease = options.lease ?? acquireTransferLease();
  assertTransferLease(lease);
  const signal = options.signal ?? AbortSignal.timeout(env.HTTP_TRANSFER_TIMEOUT_MS);
  let owned: string[] = [];
  try {
    if ((await stat(filePath)).size > env.REPO_IMPORT_MAX_BYTES) throw new BadRequestError('Import ZIP exceeds the transfer size limit');
    const extracted = await extractRepoZip(filePath, { maxEntryBytes: env.REPO_IMPORT_MAX_ENTRY_BYTES, maxTotalBytes: env.REPO_IMPORT_MAX_TOTAL_BYTES, maxEntryCount: env.REPO_IMPORT_MAX_ENTRIES, signal });
    owned = extracted.writtenFiles;
    const parsed = repoManifestSchema.safeParse(extracted.manifest);
    if (!parsed.success) throw new ValidationError('Invalid manifest.json', parsed.error.flatten().fieldErrors);
    if (options.expectedLibraryFiles !== undefined) assertLibraryFilesMatch(parsed.data.libraryFiles, options.expectedLibraryFiles);
    // Repositories may edit metadata without rewriting the embedded manifest.
    const manifest = options.endpointManifest ?? parsed.data;
    const validatedLibraryFiles = await validateExtractedLibraryFiles(manifest.libraryFiles, extracted.libraryFiles, signal);
    let remaining = env.REPO_IMPORT_MAX_TOTAL_BYTES - (extracted.totalBytes ?? 0);
    for (const field of ARTWORK_FIELDS) {
      const value = manifest[field];
      if (!value || extracted.images.has(value) || !/^https?:\/\//i.test(value)) continue;
      const artwork = await downloadArtwork(value, { signal, maxBytes: Math.min(env.REPO_IMPORT_MAX_ENTRY_BYTES, remaining) });
      owned.push(artwork.path);
      extracted.images.set(value, artwork.url);
      remaining -= artwork.size;
    }
    signal.throwIfAborted();
    const imported = await withResolvedLibraryFiles(manifest.libraryFiles, validatedLibraryFiles, signal, (tx, selections) => {
      const [created] = tx.insert(games).values(buildGameInsert(manifest, extracted, { repoId: options.sourceRepoId, newId: crypto.randomUUID() })).returning().all();
      insertLibraryFiles(tx, 'game', created!.id, manifest.libraryFiles, validatedLibraryFiles, selections);
      return created!;
    });
    // Release cleanup ownership immediately after commit, before serialization/events.
    owned = [];
    await Promise.all(imported.discarded.map(file => retireLibraryFile(file)));
    return imported.value;
  } catch (error) {
    await Promise.allSettled(owned.map(file => rm(file, { force: true })));
    throw error;
  } finally {
    if (!options.lease) lease.release();
  }
}

export async function importGameController(req: Request) {
  if (!req.file) throw new BadRequestError('No import file uploaded');
  try {
    const game = await importGameFromPath(req.file.path, { signal: getIngestionSignal(req), lease: getIngestionLease(req) });
    commitIngestion(req);
    const resource = GameResource.make(game);
    broadcast({ type: 'game:created', payload: resource as never });
    return resource;
  } finally {
    await rm(req.file.path, { force: true });
  }
}
