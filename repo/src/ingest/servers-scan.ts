import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import { deleteServer, getAllServerIds } from '@/db/servers.repository';
import { deleteRevisions } from '@/db/revisions.repository';
import { logger } from '@/shared/logger';
import type { ServerIngestService } from './servers-ingest';
import { MANIFEST_MAX_BYTES } from './servers-ingest';
import { isValidId } from './paths';
import { parseServerManifest } from './server-manifest';
import { readJsonEntry, validateExportEntries } from './zip';

export interface ServerScanSummary {
  scanned: number;
  ingested: number;
  skipped: number;
  pruned: number;
  errors: number;
}

export interface ServerScanOptions {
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
 * Walks the server zips directory, indexes every valid server export,
 * normalizes filenames to the manifest id, and prunes rows whose zip is gone.
 *
 * Pruning only runs after a successful directory listing: if the directory
 * cannot be read, the scan aborts instead of treating the catalog as empty and
 * deleting everything.
 */
export class ServerScanService {
  constructor(
    private deps: { config: AppConfig; db: Database; ingest: ServerIngestService },
  ) {}

  async run(options: ServerScanOptions = {}): Promise<ServerScanSummary> {
    const prune = options.prune ?? true;
    const { config, db, ingest } = this.deps;
    const summary: ServerScanSummary = {
      scanned: 0,
      ingested: 0,
      skipped: 0,
      pruned: 0,
      errors: 0,
    };
    const seen = new Set<string>();

    await mkdir(config.REPO_SERVER_ZIPS_DIR, { recursive: true });

    let files: string[];
    try {
      files = await readdir(config.REPO_SERVER_ZIPS_DIR);
    } catch (err) {
      throw new Error(
        `Failed to read server zips directory: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    for (const file of files) {
      if (!/^[A-Za-z0-9_-]+\.zip$/.test(file)) continue;

      const filePath = path.join(config.REPO_SERVER_ZIPS_DIR, file);
      const fileId = file.slice(0, -'.zip'.length);
      summary.scanned += 1;

      try {
        const raw = await readJsonEntry(filePath, 'game-server.json', {
          ...ingest.zipLimits,
          maxEntryBytes: Math.min(ingest.zipLimits.maxEntryBytes, MANIFEST_MAX_BYTES),
        });
        if (!raw) throw new Error('missing game-server.json');
        const manifest = parseServerManifest(raw);
        seen.add(manifest.id);

        // Normalize the filename to the manifest id, never overwriting an
        // existing archive that claims the same id.
        let finalPath = filePath;
        const expected = `${manifest.id}.zip`;
        if (file !== expected) {
          await validateExportEntries(filePath, {
            libraryFiles: manifest.libraryFiles, manifestBytes: raw.length,
          }, ingest.zipLimits);
          const target = path.join(config.REPO_SERVER_ZIPS_DIR, expected);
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
        logger.warn('Failed to process server zip during scan', {
          file,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (prune) {
      for (const id of getAllServerIds(db)) {
        if (seen.has(id)) continue;
        try {
          await rm(path.join(config.REPO_SERVER_ZIPS_DIR, `${id}.zip`), { force: true });
          db.transaction(() => {
            deleteServer(db, id);
            deleteRevisions(db, 'server', id);
          })();
          summary.pruned += 1;
        } catch (err) {
          summary.errors += 1;
          logger.warn('Failed to prune server', {
            id,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return summary;
  }
}

export function createServerScanService(deps: {
  config: AppConfig;
  db: Database;
  ingest: ServerIngestService;
}): ServerScanService {
  return new ServerScanService(deps);
}
