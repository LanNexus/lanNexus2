import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { migrate } from './migrate';

/**
 * Open the SQLite database, apply pragmas, and run migrations.
 * The parent directory is created if it does not exist.
 */
export function openDatabase(dbPath: string): Database {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.run('PRAGMA journal_mode = WAL;');
  db.run('PRAGMA foreign_keys = ON;');
  db.run('PRAGMA synchronous = NORMAL;');
  // The CLI scans games and servers concurrently; wait out short write locks.
  db.run('PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}
