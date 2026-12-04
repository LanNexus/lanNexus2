import type { Database } from 'bun:sqlite';
import { readMigrationFiles, type MigrationMeta } from 'drizzle-orm/migrator';

const LAST_SHARED_MIGRATION = 1795203226114; // 0015_zippy_sleepwalker
const LIBRARY_REPAIR_MIGRATION = 1795995200516; // 0026_repair_library_files
const LIBRARY_MIGRATIONS = new Set([1795200152152, 1795203226114]);

export function applyMigrations(sqlite: Database, migrationsFolder: string): void {
  const migrations = readMigrationFiles({ migrationsFolder });
  // SQLite ignores foreign_keys changes inside Drizzle's transaction. Disable
  // them outside it so rebuilding users cannot cascade-delete player history.
  sqlite.run('PRAGMA foreign_keys = OFF');
  try {
    sqlite.transaction(() => {
      sqlite.run(`CREATE TABLE IF NOT EXISTS __drizzle_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC
      )`);
      const applied = sqlite.query<{ hash: string; created_at: number }, []>(
        'SELECT hash, created_at FROM __drizzle_migrations',
      ).all();
      const hashes = new Set(applied.map(row => row.hash));
      const sharedThrough = Math.max(0, ...applied.filter(row => row.created_at <= LAST_SHARED_MIGRATION).map(row => row.created_at));
      const record = sqlite.query('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)');
      function apply(migration: MigrationMeta) {
        for (const statement of migration.sql) sqlite.run(statement);
        record.run(migration.hash, migration.folderMillis);
        hashes.add(migration.hash);
      }

      // Keep timestamp ordering for the shared history. After the branches
      // diverged, a newer migration may be recorded even when the other
      // branch's earlier migrations are missing. Their SQL hashes still match.
      const repair = migrations.find(migration => migration.folderMillis === LIBRARY_REPAIR_MIGRATION);
      const libraryRepaired = repair !== undefined && hashes.has(repair.hash);
      for (const migration of migrations) {
        if (migration.folderMillis <= LAST_SHARED_MIGRATION && migration.folderMillis > sharedThrough) {
          if (libraryRepaired && LIBRARY_MIGRATIONS.has(migration.folderMillis)) {
            record.run(migration.hash, migration.folderMillis);
            hashes.add(migration.hash);
          } else {
            apply(migration);
          }
        }
      }
      if (repair && !hashes.has(repair.hash)) apply(repair);
      for (const migration of migrations) {
        if (migration.folderMillis > LAST_SHARED_MIGRATION && !hashes.has(migration.hash)) apply(migration);
      }
      const violations = sqlite.query('PRAGMA foreign_key_check').all();
      if (violations.length) throw new Error('Database migration left foreign-key violations');
    }).immediate();
  } finally {
    sqlite.run('PRAGMA foreign_keys = ON');
  }
}
