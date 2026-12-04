import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { servers } from './servers';

export const serverScriptReviews = sqliteTable('server_script_reviews', {
  serverId: integer('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  operation: text('operation', { enum: ['install', 'uninstall', 'play', 'stop', 'query'] }).notNull(),
  needsReview: integer('needs_review', { mode: 'boolean' }).notNull(),
  reviewedRevision: text('reviewed_revision'),
}, (table) => ({
  key: primaryKey({ columns: [table.serverId, table.operation] }),
}));