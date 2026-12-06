import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import { deleteGame, getAllIds } from '@/db/games.repository';
import { deleteRevisions } from '@/db/revisions.repository';
import { logger } from '@/shared/logger';
import type { IngestService } from './ingest.service';
import { isValidId } from './paths';
import { parseManifest } from './manifest';
import { readManifest, validateExportEntries } from './zip';

export interface ScanSummary {
  scanned: number;
  ingested: number;
  skipped: number;
  pruned: number;
  errors: number;
}

export interface ScanOptions {
  /** Prune rows whose zip file is missing. Defaults to true. */
  prune?: boolean;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Walks the zips directory, indexes every valid game export, normalizes
 * filenames to the manifest id, and prunes rows whose zip file is gone.
 *
 * Pruning only runs after a successful directory listing: if the zips
 * directory cannot be read, the scan aborts instead of treating the catalog as
 * empty and deleting everything.
 */
export class ScanService {
  constructor(private deps: { config: AppConfig; db: Database; ingest: IngestService }) {}

  async run(options: ScanOptions = {}): Promise<ScanSummary> {
    const prune = options.prune ?? true;
    const { config, db, ingest } = this.deps;
    const summary: ScanSummary = { scanned: 0, ingested: 0, skipped: 0, pruned: 0, errors: 0 };
    const seen = new Set<string>();

    await mkdir(config.REPO_ZIPS_DIR, { recursive: true });

    let files: string[];
    try {
      files = await readdir(config.REPO_ZIPS_DIR);
    } catch (err) {
      throw new Error(
        `Failed to read zips directory: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    for (const file of files) {
      if (!/^[A-Za-z0-9_-]+\.zip$/.test(file)) continue;

      const filePath = path.join(config.REPO_ZIPS_DIR, file);
      const fileId = file.slice(0, -'.zip'.length);
      summary.scanned += 1;

      try {
        const raw = await readManifest(filePath, ingest.zipLimits);
        if (!raw) throw new Error('missing manifest.json');
        const manifest = parseManifest(raw);
        seen.add(manifest.id);

        // Normalize the filename to the manifest id, never overwriting an
        // existing archive that claims the same id.
        let finalPath = filePath;
        const expected = `${manifest.id}.zip`;
        if (file !== expected) {
          // Reject invalid attachment exports before normalizing their path.
          // ingestFile repeats validation before its commit/idempotent return.
          await validateExportEntries(filePath, {
            libraryFiles: manifest.libraryFiles, manifestBytes: raw.length,
          }, ingest.zipLimits);
          const target = path.join(config.REPO_ZIPS_DIR, expected);
          if (await pathExists(target)) {
            throw new Error(`Refusing to overwrite existing zip: ${expected}`);
          }
          await rename(filePath, target);
          finalPath = target;
        }

        const result = await ingest.ingestFile(finalPath, { zipInPlace: true });
        if (result.status === 201) summary.ingested += 1;
        else summary.skipped += 1;
      } catch (err) {
        // Keep the row if the file exists but could not be parsed, so a bad
        // import never silently deletes catalog entries.
        if (isValidId(fileId)) seen.add(fileId);
        summary.errors += 1;
        logger.warn('Failed to process zip during scan', {
          file,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (prune) {
      for (const id of getAllIds(db)) {
        if (seen.has(id)) continue;
        try {
          await rm(path.join(config.REPO_ZIPS_DIR, `${id}.zip`), { force: true });
          await rm(path.join(config.REPO_IMAGES_DIR, id), { recursive: true, force: true });
          db.transaction(() => {
            deleteGame(db, id);
            deleteRevisions(db, 'game', id);
          })();
          summary.pruned += 1;
        } catch (err) {
          summary.errors += 1;
          logger.warn('Failed to prune game', {
            id,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }

      await this.cleanupOrphans();
    }

    return summary;
  }

  /** Remove image directories that no longer have a matching database row. */
  private async cleanupOrphans(): Promise<void> {
    const { config, db } = this.deps;
    let entries: string[] = [];
    try {
      entries = await readdir(config.REPO_IMAGES_DIR);
    } catch {
      return;
    }

    const ids = new Set(getAllIds(db));
    for (const entry of entries) {
      if (ids.has(entry) || !isValidId(entry)) continue;
      await rm(path.join(config.REPO_IMAGES_DIR, entry), { recursive: true, force: true });
    }
  }
}

export function createScanService(deps: {
  config: AppConfig;
  db: Database;
  ingest: IngestService;
}): ScanService {
  return new ScanService(deps);
}
