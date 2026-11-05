import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '@/config';
import { openDatabase } from '@/db/client';
import { countAll } from '@/db/games.repository';
import { createApp } from './app';
import { createScanService } from '@/ingest/scan.service';
import { createIngestService } from '@/ingest/ingest.service';
import { logger } from '@/shared/logger';
import { ProcessLock } from '@/shared/lock';

function ensureDirs(): void {
  for (const dir of [
    config.REPO_ZIPS_DIR,
    config.REPO_IMAGES_DIR,
    config.REPO_TMP_DIR,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

const config = loadConfig();

async function main(): Promise<void> {
  ensureDirs();

  // Hold an exclusive process lock for the server's lifetime so the CLI scan
  // cannot run concurrently and race with uploads.
  const lock = new ProcessLock(path.join(config.REPO_TMP_DIR, 'repo.lock'));
  lock.acquire();

  const db = openDatabase(config.REPO_DB_PATH);

  try {
    // Seed on first run: an empty database triggers an initial scan so a fresh
    // clone with zips already on disk is immediately usable.
    if (countAll(db) === 0) {
      logger.info('Empty database, running initial scan');
      const scan = createScanService({
        config,
        db,
        ingest: createIngestService({ config, db }),
      });
      const summary = await scan.run();
      logger.info('Initial scan complete', summary);
    }

    const app = createApp({ config, db });
    const server = Bun.serve({ port: config.PORT, fetch: app.fetch });

    logger.info(`Repo server listening on http://localhost:${config.PORT}`);

    const shutdown = (): void => {
      logger.info('Shutting down');
      server.stop(true);
      db.close();
      lock.release();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    db.close();
    lock.release();
    throw err;
  }
}

main().catch((err) => {
  logger.error('Failed to start server', {
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  process.exit(1);
});
