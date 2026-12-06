import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '@/config';
import { openDatabase } from '@/db/client';
import { createIngestService } from '@/ingest/ingest.service';
import { createServerIngestService } from '@/ingest/servers-ingest';
import { createScanService } from '@/ingest/scan.service';
import { createServerScanService } from '@/ingest/servers-scan';
import { recoverRevisions } from '@/ingest/revision-recovery';
import { logger } from '@/shared/logger';
import { ProcessLock } from '@/shared/lock';

const config = loadConfig();
mkdirSync(config.REPO_TMP_DIR, { recursive: true });

// The server holds this lock while running; refuse to scan concurrently.
const lock = new ProcessLock(path.join(config.REPO_TMP_DIR, 'repo.lock'));
try {
  lock.acquire();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const db = openDatabase(config.REPO_DB_PATH);
const gameScan = createScanService({
  config,
  db,
  ingest: createIngestService({ config, db }),
});
const serverScan = createServerScanService({
  config,
  db,
  ingest: createServerIngestService({ config, db }),
});

const asJson = process.argv.includes('--json');
const prune = !process.argv.includes('--no-prune');

let games;
let servers;
try {
  await recoverRevisions(config, db);
  [games, servers] = await Promise.all([gameScan.run({ prune }), serverScan.run({ prune })]);
} catch (err) {
  db.close();
  lock.release();
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const summary = { games, servers };
if (asJson) {
  console.log(JSON.stringify(summary));
} else {
  logger.info('Game scan complete', games);
  logger.info('Server scan complete', servers);
}

db.close();
lock.release();
if (games.errors > 0 || servers.errors > 0) process.exit(1);
