import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import { deleteGame, getGameById, upsertGame } from '@/db/games.repository';
import { NotFoundError, ValidationError } from '@/shared/errors';
import { logger } from '@/shared/logger';
import { isValidId } from './paths';
import { parseMultipart, type UploadedFile } from './multipart';
import { parseManifest, type Manifest } from './manifest';
import { extractImages, readManifest, type ZipLimits } from './zip';
import { hashFile } from './hash';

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

async function assertZipFile(filePath: string): Promise<void> {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(4);
    const { bytesRead } = await handle.read(buffer, 0, 4, 0);
    if (bytesRead < 4) throw new ValidationError('Not a valid ZIP archive');
    const magic = buffer.toString('hex');
    if (magic !== '504b0304' && magic !== '504b0506' && magic !== '504b0708') {
      throw new ValidationError('Not a valid ZIP archive');
    }
  } finally {
    await handle.close();
  }
}

export class IngestService {
  /** Per-id promise chains serialize concurrent ingests/deletes of the same game. */
  private chains = new Map<string, Promise<void>>();

  constructor(private deps: IngestDeps) {}

  /** Zip decompression bounds derived from configuration. */
  private get zipLimits(): ZipLimits {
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
  async upload(request: Request): Promise<IngestResult> {
    const tmpDir = path.join(this.deps.config.REPO_TMP_DIR, `req-${randomUUID()}`);
    try {
      const uploaded: UploadedFile = await parseMultipart(
        request,
        tmpDir,
        this.deps.config.REPO_MAX_UPLOAD_BYTES,
      );
      return await this.ingestFile(uploaded.filePath, { zipInPlace: false });
    } finally {
      await cleanupQuietly(tmpDir, { recursive: true });
    }
  }

  /**
   * Validate, hash, and store a zip file. When zipInPlace is true the file is
   * already at its final path (used by the scanner); otherwise it is copied
   * from a temp location.
   */
  async ingestFile(filePath: string, options: { zipInPlace: boolean }): Promise<IngestResult> {
    await assertZipFile(filePath);

    const { sha256, size } = await hashFile(filePath);

    const raw = await readManifest(filePath, this.zipLimits);
    if (!raw) throw new ValidationError('ZIP does not contain manifest.json');
    const rawManifest = raw.toString('utf8');
    const manifest = parseManifest(rawManifest);

    // Serialize per id and re-check idempotency inside the lock so two
    // concurrent uploads of the same content cannot both report 201.
    return this.runExclusive(manifest.id, async () => {
      const existing = getGameById(this.deps.db, manifest.id);
      if (existing && existing.sha256 === sha256) {
        const finalZipPath = path.join(this.deps.config.REPO_ZIPS_DIR, `${manifest.id}.zip`);
        // If the archive was removed behind our back, re-ingest rather than
        // reporting a false 200.
        if (await pathExists(finalZipPath)) {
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

      return this.store(filePath, manifest, rawManifest, sha256, size, options);
    });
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
      deleteGame(db, id);
    });
  }

  private async store(
    filePath: string,
    manifest: Manifest,
    rawManifest: string,
    sha256: string,
    size: number,
    options: { zipInPlace: boolean },
  ): Promise<IngestResult> {
    const { config, db } = this.deps;
    const id = manifest.id;

    const finalZipPath = path.join(config.REPO_ZIPS_DIR, `${id}.zip`);
    const finalImagesDir = path.join(config.REPO_IMAGES_DIR, id);
    const stagedZipPath = path.join(config.REPO_ZIPS_DIR, `.stage-${id}-${randomUUID()}.zip`);
    const stagedImagesDir = path.join(config.REPO_IMAGES_DIR, `.stage-${id}-${randomUUID()}`);

    await mkdir(config.REPO_ZIPS_DIR, { recursive: true });
    await mkdir(config.REPO_IMAGES_DIR, { recursive: true });
    await mkdir(stagedImagesDir, { recursive: true });

    let zipBackup: string | null = null;
    let imagesBackup: string | null = null;
    let zipInstalled = false;
    let imagesInstalled = false;

    try {
      await extractImages(filePath, stagedImagesDir, this.zipLimits);

      // For in-place scans the zip is already at its final path; only a fresh
      // upload needs to be copied in and swapped.
      if (!options.zipInPlace) {
        await copyFile(filePath, stagedZipPath);

        if (await pathExists(finalZipPath)) {
          zipBackup = path.join(config.REPO_ZIPS_DIR, `.bak-${id}-${randomUUID()}.zip`);
          await rename(finalZipPath, zipBackup);
        }
        await rename(stagedZipPath, finalZipPath);
        zipInstalled = true;
      }

      if (await pathExists(finalImagesDir)) {
        imagesBackup = path.join(config.REPO_IMAGES_DIR, `.bak-${id}-${randomUUID()}`);
        await rename(finalImagesDir, imagesBackup);
      }
      await rename(stagedImagesDir, finalImagesDir);
      imagesInstalled = true;

      const existing = getGameById(db, id);
      const now = new Date().toISOString();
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
    const previous = this.chains.get(id) ?? Promise.resolve();
    const run = previous.then(() => fn());
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(id, tail);
    try {
      return await run;
    } finally {
      if (this.chains.get(id) === tail) {
        this.chains.delete(id);
      }
    }
  }
}

export function createIngestService(deps: IngestDeps): IngestService {
  return new IngestService(deps);
}
