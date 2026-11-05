import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import path from 'node:path';
import { asc, or } from 'drizzle-orm';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import * as schema from '../../db/schema';
import { repos } from '../../db/schema';
import { escapeLike, like } from './like';

describe('escapeLike', () => {
  it('leaves ordinary text untouched', () => {
    expect(escapeLike('Alpha')).toBe('Alpha');
    expect(escapeLike('')).toBe('');
  });

  it('does not escape regex metacharacters that are not LIKE wildcards', () => {
    expect(escapeLike('a.b*c[d]')).toBe('a.b*c[d]');
  });

  it('escapes % wildcards', () => {
    expect(escapeLike('100%')).toBe('100\\%');
    expect(escapeLike('%')).toBe('\\%');
  });

  it('escapes _ wildcards', () => {
    expect(escapeLike('under_score')).toBe('under\\_score');
    expect(escapeLike('_')).toBe('\\_');
  });

  it('escapes backslashes', () => {
    expect(escapeLike('back\\slash')).toBe('back\\\\slash');
    expect(escapeLike('\\')).toBe('\\\\');
  });

  it('escapes a mix of wildcards and backslashes', () => {
    expect(escapeLike('100%_off\\')).toBe('100\\%\\_off\\\\');
  });

  it('escapes every occurrence, not just the first', () => {
    expect(escapeLike('%%%')).toBe('\\%\\%\\%');
    expect(escapeLike('___')).toBe('\\_\\_\\_');
    expect(escapeLike('\\\\\\')).toBe('\\\\\\\\\\\\');
  });
});

describe('like', () => {
  const sqlite = new Database(':memory:');
  sqlite.run('PRAGMA foreign_keys = ON;');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: path.join(import.meta.dir, '..', '..', 'db', 'migrations') });

  beforeAll(async () => {
    await db.insert(repos).values([
      { name: 'Alpha', baseUrl: 'http://alpha.test' },
      { name: 'Beta', baseUrl: 'http://beta.test' },
      { name: 'Gamma', baseUrl: 'http://gamma.test' },
      { name: '100% Pure', baseUrl: 'http://percent.test' },
      { name: 'under_score', baseUrl: 'http://underscore.test' },
      { name: 'underXscore', baseUrl: 'http://underx.test' },
      { name: 'underscore', baseUrl: 'http://plainunderscore.test' },
      { name: 'back\\slash', baseUrl: 'http://backslash.test' },
      { name: 'back\\%slash', baseUrl: 'http://backslash-percent.test' },
    ]);
  });

  afterAll(() => {
    sqlite.close();
  });

  const namesMatching = async (term: string): Promise<string[]> => {
    const rows = await db
      .select({ name: repos.name })
      .from(repos)
      .where(like(repos.name, term))
      .orderBy(asc(repos.name));
    return rows.map((row) => row.name).sort();
  };

  it('builds a LIKE fragment with an explicit escape character', () => {
    const query = db.select().from(repos).where(like(repos.name, 'gamma'));
    const { sql: text, params } = query.toSQL();

    expect(text).toContain('"repos"."name"');
    expect(text).toContain('like ?');
    expect(text).toContain("escape '\\'");
    expect(params).toEqual(['%gamma%']);
  });

  it('passes the escaped search term as a bound parameter', () => {
    const query = db.select().from(repos).where(like(repos.name, '100%_off\\'));
    const { sql: text, params } = query.toSQL();

    expect(text).toContain('like ?');
    expect(params).toEqual(['%100\\%\\_off\\\\%']);
  });

  it('matches a literal % instead of treating it as a wildcard', async () => {
    expect(await namesMatching('%')).toEqual(['100% Pure', 'back\\%slash']);
  });

  it('matches a literal _ instead of treating it as a single-character wildcard', async () => {
    expect(await namesMatching('under_score')).toEqual(['under_score']);
  });

  it('matches a literal backslash instead of treating it as an escape character', async () => {
    expect(await namesMatching('back\\slash')).toEqual(['back\\slash']);
  });

  it('matches a literal backslash followed by a wildcard', async () => {
    expect(await namesMatching('\\%')).toEqual(['back\\%slash']);
  });

  it('matches substrings case-insensitively', async () => {
    expect(await namesMatching('ALPHA')).toEqual(['Alpha']);
  });

  it('matches multiple rows containing the term', async () => {
    expect(await namesMatching('under')).toEqual(['underXscore', 'under_score', 'underscore']);
  });

  it('returns no rows when nothing matches', async () => {
    expect(await namesMatching('zzz')).toEqual([]);
  });

  it('composes with or()', async () => {
    const rows = await db
      .select({ name: repos.name })
      .from(repos)
      .where(or(like(repos.name, 'Alpha'), like(repos.name, 'Beta')))
      .orderBy(asc(repos.name));

    expect(rows.map((row) => row.name)).toEqual(['Alpha', 'Beta']);
  });
});
