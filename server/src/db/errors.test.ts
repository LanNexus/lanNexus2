import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { isUniqueConstraintError } from './errors';

const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull().unique(),
});

describe('isUniqueConstraintError', () => {
  it('detects the SQLite unique-constraint error code', () => {
    expect(isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT_UNIQUE' })).toBe(true);
  });

  it('detects a unique-constraint message', () => {
    expect(isUniqueConstraintError({ message: 'UNIQUE constraint failed: users.email' })).toBe(true);
  });

  it('rejects other error shapes', () => {
    expect(isUniqueConstraintError({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })).toBe(false);
    expect(isUniqueConstraintError(new Error('something else'))).toBe(false);
    expect(isUniqueConstraintError(null)).toBe(false);
    expect(isUniqueConstraintError(undefined)).toBe(false);
    expect(isUniqueConstraintError('UNIQUE constraint failed')).toBe(false);
  });

  it('detects a real unique violation from the driver', async () => {
    const sqlite = new Database(':memory:');
    sqlite.run('CREATE TABLE users (id integer primary key autoincrement not null, email text not null)');
    sqlite.run('CREATE UNIQUE INDEX users_email_unique ON users(email)');
    const db = drizzle(sqlite);

    await db.insert(users).values({ email: 'a@b.c' });

    try {
      await db.insert(users).values({ email: 'a@b.c' });
      expect.unreachable('expected a unique constraint violation');
    } catch (err) {
      expect(isUniqueConstraintError(err)).toBe(true);
    }
  });
});
