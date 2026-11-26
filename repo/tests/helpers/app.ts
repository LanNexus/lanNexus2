import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Database } from 'bun:sqlite';
import { createApp } from '@/app';
import type { AppConfig } from '@/config';
import { openDatabase } from '@/db/client';

export const PUBLIC_URL = 'http://test.local';

export interface TestContext {
  app: ReturnType<typeof createApp>;
  db: Database;
  config: AppConfig;
  dir: string;
  cleanup: () => void;
}

/**
 * Build an isolated app instance: a fresh temp directory, a fresh SQLite
 * database, and a config that points at both. No network or ports involved.
 */
export function createTestContext(overrides: Partial<AppConfig> = {}): TestContext {
  const dir = mkdtempSync(path.join(tmpdir(), 'repo-test-'));
  const dataDir = path.join(dir, 'data');
  const zipsDir = path.join(dir, 'zips');
  const imagesDir = path.join(dir, 'images');
  const serverZipsDir = path.join(dir, 'server-zips');
  const tmpDir = path.join(dir, 'tmp');
  for (const sub of [dataDir, zipsDir, imagesDir, serverZipsDir, tmpDir]) {
    mkdirSync(sub, { recursive: true });
  }

  const config: AppConfig = {
    PORT: 4000,
    REPO_DB_PATH: path.join(dataDir, 'repo.db'),
    REPO_ZIPS_DIR: zipsDir,
    REPO_IMAGES_DIR: imagesDir,
    REPO_SERVER_ZIPS_DIR: serverZipsDir,
    REPO_TMP_DIR: tmpDir,
    REPO_PUBLIC_URL: PUBLIC_URL,
    REPO_CORS_ORIGIN: undefined,
    REPO_AUTH_TOKEN: undefined,
    REPO_MAX_UPLOAD_BYTES: 2147483648,
    REPO_TRANSFER_TIMEOUT_MS: 21600000,
    REPO_ZIP_MAX_ENTRY_BYTES: 536870912,
    REPO_ZIP_MAX_TOTAL_BYTES: 2147483648,
    REPO_ZIP_MAX_ENTRIES: 1000,
    LOG_LEVEL: 'error',
    NODE_ENV: 'test',
    ...overrides,
  };

  const db = openDatabase(config.REPO_DB_PATH);
  const app = createApp({ config, db });

  return {
    app,
    db,
    config,
    dir,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Build a multipart form body with a single file part named "file". */
export function uploadForm(zip: Uint8Array, filename = 'game.zip'): FormData {
  const form = new FormData();
  form.append('file', new Blob([zip], { type: 'application/zip' }), filename);
  return form;
}

/** Build a game-edit form body with optional name and icon fields. */
export function updateForm(
  name?: string,
  icon?: Uint8Array,
  iconFilename = 'icon.png',
  iconType = 'image/png',
): FormData {
  const form = new FormData();
  if (name !== undefined) form.append('name', name);
  if (icon !== undefined) {
    form.append('icon', new Blob([icon], { type: iconType }), iconFilename);
  }
  return form;
}
