import { sql, type Column } from 'drizzle-orm';

/** Escape LIKE wildcards so a search term matches literally. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Build a LIKE comparison with an explicit escape character. SQLite has no
 * default escape character, so without ESCAPE a backslash is literal and
 * `\%` does not escape the wildcard.
 */
export function like(column: Column, term: string) {
  return sql`${column} LIKE ${`%${escapeLike(term)}%`} ESCAPE '\\'`;
}
