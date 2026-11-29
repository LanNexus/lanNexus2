import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { applyMigrations } from '@/db/apply-migrations';
import { APP_ASSET_ROOT, env } from '../config';
import * as schema from './schema';

// The database stores password hashes, session tokens, and OAuth tokens, so
// create files with owner-only permissions.
process.umask(0o077);

const isMemory = env.DATABASE_PATH === ':memory:';

if (!isMemory) {
  mkdirSync(path.dirname(env.DATABASE_PATH), { recursive: true });
  chmodSync(path.dirname(env.DATABASE_PATH), 0o700);
}

const sqlite = new Database(env.DATABASE_PATH);

if (!isMemory) chmodSync(env.DATABASE_PATH, 0o600);

sqlite.run('PRAGMA journal_mode = WAL;');
sqlite.run('PRAGMA foreign_keys = ON;');
sqlite.run('PRAGMA synchronous = NORMAL;');
sqlite.run('PRAGMA busy_timeout = 5000;');

export const db = drizzle(sqlite, { schema });

// Apply pending migrations on startup so a fresh checkout only needs
// `bun run dev`. The generated migrations also ship in the standalone binary.
const migrationsFolder = path.join(APP_ASSET_ROOT, 'src', 'db', 'migrations');
if (existsSync(migrationsFolder)) {
  applyMigrations(sqlite, migrationsFolder);
}

export type DB = typeof db;
