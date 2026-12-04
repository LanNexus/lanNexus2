import { afterAll, describe, expect, it } from 'bun:test';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import * as schema from './schema';
import { games, playSessions, repos, users } from './schema';
import { isUniqueConstraintError } from './errors';
import { applyMigrations } from '@/db/apply-migrations';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { initialUserRole } from '@/db/initial-user-role';
import { durationSeconds } from '@/modules/play-sessions/play-sessions.duration';

/**
 * End-to-end checks against a throwaway in-memory SQLite database. The real
 * schema is applied with the shipped migrations, so these tests exercise the
 * same DDL the server uses.
 */
const sqlite = new Database(':memory:');
sqlite.run('PRAGMA foreign_keys = ON;');
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: path.join(import.meta.dir, 'migrations') });

describe('SQLite schema and Drizzle (in-memory)', () => {
  it('upgrades a database whose library tables were created by the branch repair', () => {
    const existing = new Database(':memory:');
    try {
      const migrationsFolder = path.join(import.meta.dir, 'migrations');
      const migrations = readMigrationFiles({ migrationsFolder });
      const previous = migrations.filter(migration => migration.folderMillis <= 1795017220617 || migration.folderMillis === 1795995200516);
      existing.run('CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)');
      const record = existing.query('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)');
      for (const migration of previous) {
        for (const statement of migration.sql) existing.run(statement);
        record.run(migration.hash, migration.folderMillis === 1795995200516 ? 1795980000000 : migration.folderMillis);
      }
      existing.run("INSERT INTO library_files(name,description,os,stored_filename,original_filename,size,created_at) VALUES ('Existing','', 'any','stored.zip','original.zip',123,1)");

      applyMigrations(existing, migrationsFolder);
      applyMigrations(existing, migrationsFolder);
      expect(existing.query('SELECT name, size FROM library_files').all()).toEqual([{ name: 'Existing', size: 123 }]);
      expect(existing.query('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      existing.close();
    }
  });

  for (const source of ['feature branch', 'main'] as const) {
    it(`upgrades an existing ${source} database without replaying its migrations`, () => {
      const existing = new Database(':memory:');
      try {
        const migrationsFolder = path.join(import.meta.dir, 'migrations');
        const migrations = readMigrationFiles({ migrationsFolder });
        const earlier = migrations.filter(migration => migration.folderMillis <= 1795203226114);
        const repair = migrations.find(migration => migration.folderMillis === 1795995200516)!;
        const join = migrations.find(migration => migration.folderMillis === 1795995200517)!;
        const steam = migrations.find(migration => migration.folderMillis === 1795995200518)!;
        const previous = source === 'main'
          ? [
              ...earlier,
              { ...join, folderMillis: 1795957304340 },
              { ...steam, folderMillis: 1795965517349 },
              { ...repair, folderMillis: 1795980000000 },
            ]
          : migrations.filter(migration => migration.folderMillis < repair.folderMillis);
        existing.run('CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)');
        const record = existing.query('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)');
        for (const migration of previous) {
          for (const statement of migration.sql) existing.run(statement);
          record.run(migration.hash, migration.folderMillis);
        }
        existing.run("INSERT INTO games(id,name,type,created_at,updated_at) VALUES ('existing-game','Existing','fps',1,1)");
        if (source === 'main') {
          existing.run("UPDATE games SET `join` = 'saved join script' WHERE id = 'existing-game'");
        } else {
          existing.run("INSERT INTO cloud_settings(id,url) VALUES (1,'https://cloud.example.test')");
        }

        applyMigrations(existing, migrationsFolder);
        applyMigrations(existing, migrationsFolder);
        expect(existing.query('SELECT `join` FROM games WHERE id = ?').get('existing-game')).toEqual({
          join: source === 'main' ? 'saved join script' : null,
        });
        expect(existing.query('SELECT steam_app_id FROM servers').all()).toEqual([]);
        expect(existing.query('SELECT url FROM cloud_settings WHERE id = 1').get()).toEqual(
          source === 'main' ? null : { url: 'https://cloud.example.test' },
        );
        expect(existing.query('SELECT count(*) AS count FROM __drizzle_migrations').get()).toEqual({ count: migrations.length });
        expect(existing.query('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally {
        existing.close();
      }
    });
  }

  it('preserves existing users, OAuth links and player history when making email nullable', () => {
    const existing = new Database(':memory:');
    try {
      existing.run('PRAGMA foreign_keys = ON');
      const migrationsFolder = path.join(import.meta.dir, 'migrations');
      const migrations = readMigrationFiles({ migrationsFolder });
      existing.run('CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric)');
      for (const migration of migrations.slice(0, 3)) {
        for (const statement of migration.sql) existing.run(statement);
        existing.query('INSERT INTO __drizzle_migrations(hash,created_at) VALUES (?,?)').run(migration.hash, migration.folderMillis);
      }
      const old = drizzle(existing, { schema });
      // The old sessions table does not have kind yet.
      existing.run("INSERT INTO users(id,email,role,created_at,updated_at) VALUES (1,'existing@example.test','admin',1,1)");
      existing.run("INSERT INTO sessions(id,user_id,expires_at) VALUES ('old-session',1,2000000000)");
      existing.run("INSERT INTO games(id,name,type,created_at,updated_at) VALUES ('existing-game','Existing','fps',1,1)");
      existing.run("INSERT INTO play_sessions(game_id,user_id,started_at,created_at,updated_at) VALUES ('existing-game',1,1,1,1)");
      old.insert(schema.oauthAccounts).values({ provider: 'discord', providerAccountId: 'existing-discord', userId: 1 }).run();
      old.insert(schema.gameKeys).values({ gameId: 'existing-game', key: 'existing-key', claimedBy: 1 }).run();
      applyMigrations(existing, migrationsFolder);
      expect(old.select().from(users).get()?.role).toBe('admin');
      expect(old.select().from(playSessions).get()?.userId).toBe(1);
      expect(old.select().from(schema.oauthAccounts).get()?.userId).toBe(1);
      expect(old.select().from(schema.gameKeys).get()?.claimedBy).toBe(1);
      expect(old.select().from(schema.sessions).get()?.kind).toBe('web');
      expect(existing.query('PRAGMA foreign_key_check').all()).toHaveLength(0);
      expect(existing.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
      const basic = old.insert(users).values({ displayName: 'No email' }).returning().get();
      expect(basic?.email).toBeNull();
    } finally {
      existing.close();
    }
  });

  afterAll(() => {
    sqlite.close();
  });

  it('returns the inserted row from .returning()', async () => {
    const [repo] = await db
      .insert(repos)
      .values({ name: 'Primary', baseUrl: 'http://primary.test' })
      .returning();

    expect(repo).toBeDefined();
    expect(repo!.id).toBeGreaterThan(0);
    expect(repo!.name).toBe('Primary');
    expect(repo!.baseUrl).toBe('http://primary.test');
    expect(repo!.createdAt).toBeInstanceOf(Date);
    expect(repo!.updatedAt).toBeInstanceOf(Date);
  });

  it('grants admin to the first email account, but not anonymous desktop accounts', async () => {
    const [anonymous] = await db.insert(users).values({
      displayName: 'Anonymous player',
      role: 'user',
    }).returning();
    expect(anonymous!.role).toBe('user');

    const accounts = await Promise.all([
      db.insert(users).values({
        email: 'first-account@example.test',
        role: initialUserRole(),
      }).returning(),
      db.insert(users).values({
        email: 'second-account@example.test',
        role: initialUserRole(),
      }).returning(),
    ]);
    expect(accounts.map(([account]) => account!.role).sort()).toEqual(['admin', 'user']);
  });

  it('auto-updates updatedAt on UPDATE and leaves createdAt alone', async () => {
    const stale = new Date(Date.now() - 60_000);
    // Timestamps are stored as whole seconds, so compare against the floored value.
    const flooredStaleMs = Math.floor(stale.getTime() / 1000) * 1000;

    const [inserted] = await db
      .insert(repos)
      .values({ name: 'Stale', baseUrl: 'http://stale.test', createdAt: stale, updatedAt: stale })
      .returning();
    expect(inserted!.updatedAt.getTime()).toBe(flooredStaleMs);

    await db.update(repos).set({ name: 'Fresh' }).where(eq(repos.id, inserted!.id));

    const [updated] = await db.select().from(repos).where(eq(repos.id, inserted!.id)).limit(1);
    expect(updated!.name).toBe('Fresh');
    expect(updated!.createdAt.getTime()).toBe(flooredStaleMs);
    expect(updated!.updatedAt.getTime()).toBeGreaterThan(flooredStaleMs);
  });

  it('updates the conflicting row with onConflictDoUpdate', async () => {
    await db.insert(repos).values({ name: 'Before', baseUrl: 'http://upsert.test' }).returning();

    await db
      .insert(repos)
      .values({ name: 'After', baseUrl: 'http://upsert.test' })
      .onConflictDoUpdate({ target: repos.baseUrl, set: { name: 'After' } });

    const rows = await db.select().from(repos).where(eq(repos.baseUrl, 'http://upsert.test'));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe('After');
  });

  it('throws a unique-constraint error that isUniqueConstraintError recognizes', async () => {
    await db.insert(repos).values({ name: 'First', baseUrl: 'http://unique.test' }).returning();

    let caught: unknown;
    try {
      await db.insert(repos).values({ name: 'Second', baseUrl: 'http://unique.test' }).returning();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeDefined();
    expect(isUniqueConstraintError(caught)).toBe(true);
    expect((caught as { code?: string }).code).toBe('SQLITE_CONSTRAINT_UNIQUE');
    expect((caught as Error).message).toMatch(/UNIQUE constraint failed/i);
  });

  it('rejects a foreign-key violation without treating it as a unique violation', async () => {
    let caught: unknown;
    try {
      await db.insert(playSessions).values({ gameId: 'missing-game', userId: 1 });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeDefined();
    expect(isUniqueConstraintError(caught)).toBe(false);
  });

  it('returns whole-second durations from the play-session duration fragment', async () => {
    const [user] = await db.insert(users).values({ email: 'player@example.com' }).returning();
    const [game] = await db
      .insert(games)
      .values({ id: 'game-1', name: 'Game One', type: 'fps' })
      .returning();

    const startedAt = new Date('2026-01-01T00:00:00.000Z');
    const endedAt = new Date('2026-01-01T00:00:30.000Z');
    const [session] = await db
      .insert(playSessions)
      .values({ gameId: game!.id, userId: user!.id, startedAt, endedAt })
      .returning();

    const [row] = await db
      .select({ duration: durationSeconds })
      .from(playSessions)
      .where(eq(playSessions.id, session!.id))
      .limit(1);

    expect(row!.duration).toBe(30);

    await db.update(playSessions).set({ trackedSeconds: 12 }).where(eq(playSessions.id, session!.id));
    const [tracked] = await db.select({ duration: durationSeconds }).from(playSessions)
      .where(eq(playSessions.id, session!.id));
    expect(tracked!.duration).toBe(12);
  });
});
