import { stat, rm } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Request } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/db/client';
import { gameLibraryFiles, games, repos, servers, type Game } from '@/db/schema';
import { env } from '@/config';
import { BadRequestError, ConflictError, ValidationError } from '@/shared/errors';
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
import type { RepoRevision } from '@/modules/repos/importer/revision-selection';
import { gameUpgradeToken } from '@/modules/repos/game-upgrade-token';
import { assertServerPortsAvailable } from '@/modules/servers/servers.ports';
import { cleanupUnusedUploads, GAME_FILE_FIELDS } from '@/shared/utils/upload-cleanup';

export interface ImportGameOptions {
  sourceRepoId?: number;
  endpointManifest?: RepoManifest;
  expectedLibraryFiles?: LibraryFilesBundle;
  expectedManifest?: unknown;
  revision?: RepoRevision;
  signal?: AbortSignal;
  lease?: TransferLease;
  upgrade?: { gameId: string; localToken: string; repoId: number; remoteId: string; baseUrl: string; verifyRemote: () => Promise<void> };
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
    if (options.expectedManifest !== undefined && !isDeepStrictEqual(extracted.manifest, options.expectedManifest)) {
      throw new BadRequestError('Embedded manifest does not match the selected revision');
    }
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
      signal.throwIfAborted();
      if (options.upgrade) {
        const { gameId, localToken, repoId, remoteId, baseUrl } = options.upgrade;
        const current = tx.select().from(games).where(eq(games.id, gameId)).get();
        const ids = tx.select({ id: gameLibraryFiles.libraryFileId }).from(gameLibraryFiles)
          .where(eq(gameLibraryFiles.gameId, gameId)).all().map(row => row.id);
        const repo = tx.select().from(repos).where(eq(repos.id, repoId)).get();
        if (!current || gameUpgradeToken(current, ids) !== localToken || current.sourceRepoId !== repoId ||
            current.sourceGameId !== remoteId || !repo || repo.baseUrl !== baseUrl || !options.revision ||
            current.sourceRepoGeneration !== options.revision.generation || current.sourceRevision === null ||
            current.sourceRevision >= options.revision.revision || !current.sourceRevisionDigest) {
          throw new ConflictError('Game or repository changed during upgrade');
        }
        const { id: _id, sourceRepoId: _repoId, sourceGameId: _remoteId, status: _status, ...updates } =
          buildGameInsert(manifest, extracted, { repoId, newId: gameId });
        const [updated] = tx.update(games).set({ ...updates, sourceRepoGeneration: options.revision.generation,
          sourceRevision: options.revision.revision, sourceRevisionDigest: options.revision.sha256 })
          .where(eq(games.id, gameId)).returning().all();
        if (updates.name !== current.name) {
          tx.update(servers).set({ name: `${updates.name} Server` })
            .where(and(eq(servers.gameId, gameId), eq(servers.nameAuto, true))).run();
        }
        if (updates.gamedigType !== current.gamedigType) {
          tx.update(servers).set({ gamedigType: updates.gamedigType }).where(and(eq(servers.gameId, gameId),
            current.gamedigType === null ? isNull(servers.gamedigType) : eq(servers.gamedigType, current.gamedigType))).run();
        }
        if (updates.queryPort !== current.queryPort) {
          tx.update(servers).set({ queryPort: updates.queryPort }).where(and(eq(servers.gameId, gameId),
            current.queryPort === null ? isNull(servers.queryPort) : eq(servers.queryPort, current.queryPort))).run();
          for (const server of tx.select().from(servers).where(eq(servers.gameId, gameId)).all()) {
            assertServerPortsAvailable(tx, server, updates.queryPort ?? null);
          }
        }
        tx.delete(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, gameId)).run();
        insertLibraryFiles(tx, 'game', gameId, manifest.libraryFiles, validatedLibraryFiles, selections);
        return { game: updated!, previous: current };
      }
      const [created] = tx.insert(games).values({
        ...buildGameInsert(manifest, extracted, { repoId: options.sourceRepoId, newId: crypto.randomUUID() }),
        sourceRepoGeneration: options.revision?.generation ?? null,
        sourceRevision: options.revision?.revision ?? null,
        sourceRevisionDigest: options.revision?.sha256 ?? null,
      }).returning().all();
      insertLibraryFiles(tx, 'game', created!.id, manifest.libraryFiles, validatedLibraryFiles, selections);
      return { game: created!, previous: null };
    }, options.upgrade?.verifyRemote);
    // Release cleanup ownership immediately after commit, before serialization/events.
    owned = [];
    if (imported.value.previous) cleanupUnusedUploads(GAME_FILE_FIELDS.map(field => imported.value.previous![field]));
    await Promise.all(imported.discarded.map(file => retireLibraryFile(file)));
    return imported.value.game;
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
