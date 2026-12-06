import type { Database } from 'bun:sqlite';
import {
  CREATE_GAMES_TABLE,
  CREATE_INDEXES,
  CREATE_SERVERS_TABLE,
  CREATE_SERVER_INDEXES,
  CREATE_REPOSITORY_REVISIONS_TABLES,
} from './schema';

const MIGRATIONS: Array<{ version: number; sql: string[] }> = [
  { version: 1, sql: [CREATE_GAMES_TABLE, ...CREATE_INDEXES] },
  { version: 2, sql: [CREATE_SERVERS_TABLE, ...CREATE_SERVER_INDEXES] },
  { version: 3, sql: CREATE_REPOSITORY_REVISIONS_TABLES },
];

/**
 * Minimal forward-only migration runner. The database is disposable (it can be
 * rebuilt by scanning the zips directory), so migrations are intentionally low
 * stakes; CREATE ... IF NOT EXISTS keeps v1 idempotent.
 */
export function migrate(db: Database): void {
  const row = db.query('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;

  for (const migration of MIGRATIONS) {
    if (current >= migration.version) continue;
    const apply = db.transaction(() => {
      for (const statement of migration.sql) {
        db.run(statement);
      }
      db.run(`PRAGMA user_version = ${migration.version}`);
    });
    apply();
  }
}
