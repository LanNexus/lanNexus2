import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { env } from '../config';

process.umask(0o077);

const isMemory = env.DATABASE_PATH === ':memory:';

if (!isMemory) {
  mkdirSync(path.dirname(env.DATABASE_PATH), { recursive: true });
  chmodSync(path.dirname(env.DATABASE_PATH), 0o700);
}

const sqlite = new Database(env.DATABASE_PATH);

if (!isMemory) chmodSync(env.DATABASE_PATH, 0o600);

sqlite.run('PRAGMA foreign_keys = ON;');
const db = drizzle(sqlite);

migrate(db, { migrationsFolder: path.join(import.meta.dir, 'migrations') });

console.log(`Migrations applied to ${env.DATABASE_PATH}`);
