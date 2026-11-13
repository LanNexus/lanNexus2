import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { escapeLike, like } from './like';

const items = sqliteTable('items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
});

describe('escapeLike', () => {
  it('escapes percent, underscore, and backslash', () => {
    expect(escapeLike('100%')).toBe('100\\%');
    expect(escapeLike('a_b')).toBe('a\\_b');
    expect(escapeLike('a\\b')).toBe('a\\\\b');
  });

  it('leaves ordinary text untouched', () => {
    expect(escapeLike('OpenTTD')).toBe('OpenTTD');
    expect(escapeLike('')).toBe('');
  });
});

describe('like', () => {
  const sqlite = new Database(':memory:');
  sqlite.run('CREATE TABLE items (id integer primary key autoincrement not null, name text not null)');
  sqlite.run('CREATE UNIQUE INDEX items_name_unique ON items(name)');
  const db = drizzle(sqlite);

  it('matches literal text', async () => {
    await db.insert(items).values([{ name: 'OpenTTD' }, { name: '100% Pure' }, { name: 'a_b' }]);

    const rows = await db.select().from(items).where(like(items.name, 'Open'));
    expect(rows.map((r) => r.name)).toEqual(['OpenTTD']);
  });

  it('treats percent as a literal, not a wildcard', async () => {
    const rows = await db.select().from(items).where(like(items.name, '%'));
    expect(rows.map((r) => r.name)).toEqual(['100% Pure']);
  });

  it('treats underscore as a literal, not a wildcard', async () => {
    const rows = await db.select().from(items).where(like(items.name, '_'));
    expect(rows.map((r) => r.name)).toEqual(['a_b']);
  });
});
