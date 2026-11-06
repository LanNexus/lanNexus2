import { sqliteTable, text, integer, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

/**
 * A registered remote lanNexus2 repo API. `baseUrl` is the root URL of the
 * remote service (e.g. http://192.168.1.5:4000); the importer appends
 * /games, /games/:id/manifest, etc.
 */
export const repos = sqliteTable('repos', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  baseUrl: text('base_url').notNull(),
  /**
   * Bearer token the server presents to this repo for authenticated write
   * operations (upload/remove). Nullable: repos without a token are open.
   * Stored in plaintext because it must be replayed to the remote service.
   */
  authToken: text('auth_token'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().$onUpdateFn(() => new Date()),
}, (table) => ({
  baseUrlUnique: uniqueIndex('repos_base_url_unique').on(table.baseUrl),
  nameIdx: index('repos_name_idx').on(table.name),
}));

export type Repo = typeof repos.$inferSelect;
export type NewRepo = typeof repos.$inferInsert;
