import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { servers } from './servers';

/** Private coordinator state; never serialized as part of a Server resource. */
export const serverReadiness = sqliteTable('server_readiness', {
  serverId: integer('server_id').primaryKey().references(() => servers.id, { onDelete: 'cascade' }),
  attemptId: text('attempt_id').notNull(),
  deadlineMs: integer('deadline_ms').notNull(),
});
