import type { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';

export function applyMigrations(sqlite: Database, migrationsFolder: string): void {
  // SQLite ignores foreign_keys changes inside Drizzle's transaction. Disable
  // them outside it so rebuilding users cannot cascade-delete player history.
  sqlite.run('PRAGMA foreign_keys = OFF');
  try {
    migrate(drizzle(sqlite), { migrationsFolder });
    const violations = sqlite.query('PRAGMA foreign_key_check').all();
    if (violations.length) throw new Error('Database migration left foreign-key violations');
  } finally {
    sqlite.run('PRAGMA foreign_keys = ON');
  }
}
