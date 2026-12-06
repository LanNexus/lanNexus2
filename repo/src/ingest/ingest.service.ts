import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import { deleteGame, getGameById, upsertGame } from '@/db/games.repository';
import { deleteRevisions, getLatestRevision, recordRevision } from '@/db/revisions.repository';
import { NotFoundError, ValidationError } from '@/shared/errors';
import { logger } from '@/shared/logger';
import { isValidId } from './paths';
import { parseMultipart, type UploadedFile } from './multipart';
import { parseManifest, type Manifest } from './manifest';
import { assertZipFile, validateExportEntries, readManifest, type ZipLimits } from './zip';
import { hashFile } from './hash';
import { KeyedMutex } from './keyed-mutex';
import { acquireIngest } from './admission';
import { stageUpload } from './stage-upload';
import { retainRevisionSnapshot, revisionSnapshotPath } from './revision-snapshot';
import { checkPromotion, resolvePromotion, type Promotion } from './promotion';
import { checkPublication, type Publication } from './publication';

export interface IngestResult {
  status: 200 | 201;
  id: string;
  manifest: Manifest;
  rawManifest: string;
  sha256: string;
  size: number;
}

export interface IngestDeps {
  config: AppConfig;
  db: Database;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function cleanupQuietly(target: string, options: { recursive?: boolean } = {}): Promise<void> {
  try {
    await rm(target, { recursive: options.recursive ?? false, force: true });
  } catch (err) {
    logger.warn('Failed to clean up temporary file', {
      target,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export class IngestService {
  /** Per-id promise chains serialize concurrent ingests/deletes of the same game. */
  private mutex = new KeyedMutex();

  constructor(private deps: IngestDeps) {}

  /** Zip decompression bounds derived from configuration. */
  get zipLimits(): ZipLimits {
    const { REPO_ZIP_MAX_ENTRY_BYTES, REPO_ZIP_MAX_TOTAL_BYTES, REPO_ZIP_MAX_ENTRIES } =
      this.deps.config;
    return {
      maxEntryBytes: REPO_ZIP_MAX_ENTRY_BYTES,
      maxTotalBytes: REPO_ZIP_MAX_TOTAL_BYTES,
      maxEntries: REPO_ZIP_MAX_ENTRIES,
    };
  }

  /**
   * Stream a multipart upload to a temp file, then run it through the ingest
   * pipeline. The temp directory is always cleaned up.
   */
  async upload(request: Request, publication?: Publication): Promise<IngestResult> {
    const release = acquireIngest();
    const tmpDir = path.join(this.deps.config.REPO_TMP_DIR, `req-${randomUUID()}`);
    try {
      const uploaded: UploadedFile = await parseMultipart(
        request,
        tmpDir,
        this.deps.config.REPO_MAX_UPLOAD_BYTES,
      );
      request.signal.throwIfAborted();
      return await this.ingestAccepted(uploaded.filePath, {
        zipInPlace: false, owned: true, signal: request.signal, publication,
      });
    } finally {
      await cleanupQuietly(tmpDir, { recursive: true });
      release();
    }
  }

  /**
   * Validate, hash, and store a zip file. When zipInPlace is true the file is
   * already at its final path (used by the scanner); otherwise the caller's
   * source is copied. Only upload() may consume its owned temporary file.
   */
  async ingestFile(filePath: string, options: { zipInPlace: boolean; signal?: AbortSignal }): Promise<IngestResult> {
    const release = acquireIngest();
    try {
      return await this.ingestAccepted(filePath, options);
    } finally {
      release();
    }
  }

  async promote(id: string, generation: string, revision: number, expectedLatestRevision: number, signal?: AbortSignal): Promise<IngestResult> {
    const release = acquireIngest();
    try {
      const promotion = resolvePromotion(this.deps.db, 'game', id, generation, revision, expectedLatestRevision);
      return await this.ingestAccepted(revisionSnapshotPath(this.deps.config.REPO_ZIPS_DIR, promotion.target.sha256), {
        zipInPlace: false, owned: false, signal, promotion,
      });
    } finally {
      release();
    }
  }

  private async ingestAccepted(
    filePath: string,
    options: { zipInPlace: boolean; owned?: boolean; signal?: AbortSignal; promotion?: Promotion; publication?: Publication },
  ): Promise<IngestResult> {
    const { signal } = options;
    signal?.throwIfAborted();
    await assertZipFile(filePath, signal);
    signal?.throwIfAborted();

    const { sha256, size } = await hashFile(filePath, signal);
    signal?.throwIfAborted();

    const raw = await readManifest(filePath, this.zipLimits, signal);
    signal?.throwIfAborted();
    if (!raw) throw new ValidationError('ZIP does not contain manifest.json');
    const rawManifest = raw.toString('utf8');
    const manifest = parseManifest(rawManifest);

    // Validate even byte-identical uploads/scans before the idempotent return.
    // Keep extracted images staged on their destination filesystem for the
    // existing atomic replacement/rollback path, and discard attachment bytes.
    const stagedImagesDir = path.join(this.deps.config.REPO_IMAGES_DIR, `.stage-${manifest.id}-${randomUUID()}`);
    try {
      await mkdir(stagedImagesDir, { recursive: true });
      await validateExportEntries(filePath, {
        libraryFiles: manifest.libraryFiles,
        manifestBytes: raw.length,
        imagesDir: stagedImagesDir,
      }, this.zipLimits, signal);

      // Serialize per id and re-check idempotency inside the lock so two
      // concurrent uploads of the same content cannot both report 201.
      return await this.runExclusive(options.publication?.id ?? options.promotion?.id ?? manifest.id, async () => {
        signal?.throwIfAborted();
        if (options.publication) checkPublication(this.deps.db, 'game', options.publication, manifest.id);
        if (options.promotion) checkPromotion(this.deps.db, 'game', options.promotion, manifest.id, sha256, size);
        const existing = getGameById(this.deps.db, manifest.id);
        const zipDirectory = this.deps.config.REPO_ZIPS_DIR;
        const finalZipPath = path.join(zipDirectory, `${manifest.id}.zip`);
        let previous = existing && !getLatestRevision(this.deps.db, 'game', manifest.id)
          ? existing : null;
        if (previous) {
          const previousSource = previous.sha256 === sha256 ? filePath : finalZipPath;
          const snapshot = await retainRevisionSnapshot(zipDirectory, previousSource, previous, signal);
          const embedded = await readManifest(snapshot, this.zipLimits, signal);
          if (!embedded || parseManifest(embedded.toString('utf8')).id !== manifest.id) {
            throw new ValidationError('Legacy game snapshot has an invalid manifest');
          }
          previous = { ...previous, manifest: embedded.toString('utf8') };
        }
        await retainRevisionSnapshot(zipDirectory, filePath, { sha256, size }, signal);
        if (!options.promotion && existing && existing.sha256 === sha256) {
          // If the archive was removed behind our back, re-ingest rather than
          // reporting a false 200.
          const exists = await pathExists(finalZipPath);
          signal?.throwIfAborted();
          if (exists) {
            if (options.publication) checkPublication(this.deps.db, 'game', options.publication, manifest.id);
            if (previous) recordRevision(this.deps.db, {
              kind: 'game', itemId: manifest.id, sha256: previous.sha256,
              size: previous.size, manifest: previous.manifest,
            });
            return {
              status: 200 as const,
              id: manifest.id,
              manifest: parseManifest(existing.manifest),
              rawManifest: existing.manifest,
              sha256: existing.sha256,
              size: existing.size,
            };
          }
        }

        return this.store(filePath, manifest, rawManifest, sha256, size, options, stagedImagesDir, previous);
      });
    } finally {
      await cleanupQuietly(stagedImagesDir, { recursive: true });
    }
  }

  /**
   * Delete a game's row, zip, and images. Runs inside the per-id chain so it
   * cannot race an in-flight upload or download.
   */
  async remove(id: string): Promise<void> {
    if (!isValidId(id)) throw new NotFoundError('Game not found');
    await this.runExclusive(id, async () => {
      const { config, db } = this.deps;
      await rm(path.join(config.REPO_ZIPS_DIR, `${id}.zip`), { force: true });
      await rm(path.join(config.REPO_IMAGES_DIR, id), { recursive: true, force: true });
      db.transaction(() => {
        deleteGame(db, id);
        deleteRevisions(db, 'game', id);
      })();
    });
  }

  private async store(
    filePath: string,
    manifest: Manifest,
    rawManifest: string,
    sha256: string,
    size: number,
    options: { zipInPlace: boolean; owned?: boolean; signal?: AbortSignal; promotion?: Promotion; publication?: Publication },
    stagedImagesDir: string,
    previous: ReturnType<typeof getGameById> | null,
  ): Promise<IngestResult> {
    const { config, db } = this.deps;
    const { signal } = options;
    signal?.throwIfAborted();
    const id = manifest.id;

    const finalZipPath = path.join(config.REPO_ZIPS_DIR, `${id}.zip`);
    const finalImagesDir = path.join(config.REPO_IMAGES_DIR, id);
    const stagedZipPath = path.join(config.REPO_ZIPS_DIR, `.stage-${id}-${randomUUID()}.zip`);

    await mkdir(config.REPO_ZIPS_DIR, { recursive: true });
    signal?.throwIfAborted();
    await mkdir(config.REPO_IMAGES_DIR, { recursive: true });
    signal?.throwIfAborted();

    let zipBackup: string | null = null;
    let imagesBackup: string | null = null;
    let zipInstalled = false;
    let imagesInstalled = false;

    try {
      // For in-place scans the zip is already at its final path; only a fresh
      // upload needs to be staged and swapped.
      if (!options.zipInPlace) {
        await stageUpload(filePath, stagedZipPath, options.owned === true, signal);
        signal?.throwIfAborted();

        const exists = await pathExists(finalZipPath);
        signal?.throwIfAborted();
        if (exists) {
          zipBackup = path.join(config.REPO_ZIPS_DIR, `.bak-${id}-${randomUUID()}.zip`);
          await rename(finalZipPath, zipBackup);
          signal?.throwIfAborted();
        }
        signal?.throwIfAborted();
        await rename(stagedZipPath, finalZipPath);
        zipInstalled = true;
        signal?.throwIfAborted();
      }

      const imagesExist = await pathExists(finalImagesDir);
      signal?.throwIfAborted();
      if (imagesExist) {
        imagesBackup = path.join(config.REPO_IMAGES_DIR, `.bak-${id}-${randomUUID()}`);
        await rename(finalImagesDir, imagesBackup);
        signal?.throwIfAborted();
      }
      signal?.throwIfAborted();
      await rename(stagedImagesDir, finalImagesDir);
      imagesInstalled = true;
      signal?.throwIfAborted();

      const existing = getGameById(db, id);
      const now = new Date().toISOString();
      signal?.throwIfAborted();
      db.transaction(() => {
      if (options.publication) checkPublication(db, 'game', options.publication, id);
      if (previous) recordRevision(db, {
        kind: 'game', itemId: id, sha256: previous.sha256,
        size: previous.size, manifest: previous.manifest,
      });
      recordRevision(db, { kind: 'game', itemId: id, sha256, size, manifest: rawManifest }, { force: !!options.promotion });
      upsertGame(db, {
        id,
        name: manifest.name,
        type: manifest.type,
        status: manifest.status ?? 'Draft',
        description: manifest.description ?? null,
        needsKey: manifest.needsKey ?? false,
        icon: manifest.icon ?? null,
        logo: manifest.logo ?? null,
        headerImage: manifest.headerImage ?? null,
        imageCard: manifest.imageCard ?? null,
        heroImage: manifest.heroImage ?? null,
        executable: manifest.executable ?? null,
        executables: manifest.executables ? JSON.stringify(manifest.executables) : null,
        steamAppId: manifest.steamAppId ?? null,
        rawgId: manifest.rawgId ?? null,
        steamGridDbId: manifest.steamGridDbId ?? null,
        manifest: rawManifest,
        sha256,
        size,
        updatedAt: manifest.updatedAt ?? now,
        createdAt: existing?.created_at ?? now,
        ingestedAt: existing?.ingested_at ?? now,
      });
      })();
    } catch (err) {
      try {
        if (imagesInstalled) {
          await rm(finalImagesDir, { recursive: true, force: true });
        }
        if (imagesBackup) {
          await rename(imagesBackup, finalImagesDir);
        }
        if (!options.zipInPlace) {
          if (zipInstalled) {
            await rm(finalZipPath, { force: true });
          }
          if (zipBackup) {
            await rename(zipBackup, finalZipPath);
          }
        }
      } catch (rollbackErr) {
        logger.error('Failed to roll back ingest', {
          id,
          message: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
        });
      }
      throw err;
    } finally {
      await cleanupQuietly(stagedImagesDir, { recursive: true });
      if (!options.zipInPlace) {
        await cleanupQuietly(stagedZipPath);
      }
    }

    // The DB row is committed; removing the backups is best-effort and must
    // never roll back a successful ingest.
    if (zipBackup) await cleanupQuietly(zipBackup);
    if (imagesBackup) await cleanupQuietly(imagesBackup, { recursive: true });

    return { status: 201, id, manifest, rawManifest, sha256, size };
  }

  /**
   * Run `fn` exclusively for this game id. Ingests, deletes, and manual edits
   * share these chains so a read-modify-write cannot interleave with them.
   */
  async runExclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    return this.mutex.run(id, fn);
  }
}

export function createIngestService(deps: IngestDeps): IngestService {
  return new IngestService(deps);
}
