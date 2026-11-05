import { afterAll, describe, expect, it } from 'bun:test';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import * as schema from './schema';
import { games, playSessions, repos, users } from './schema';
import { isUniqueConstraintError } from './errors';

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

    // Mirrors the fragment used by the play-sessions and activities controllers.
    const durationSeconds = sql`COALESCE(${playSessions.endedAt}, CAST(strftime('%s','now') AS INTEGER)) - ${playSessions.startedAt}`;
    const [row] = await db
      .select({ duration: durationSeconds })
      .from(playSessions)
      .where(eq(playSessions.id, session!.id))
      .limit(1);

    expect(row!.duration).toBe(30);
  });
});
