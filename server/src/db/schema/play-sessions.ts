import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import { games } from './games';
import { users } from './users';

export const playSessions = sqliteTable('play_sessions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  startedAt: integer('started_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
  endedAt: integer('ended_at', { mode: 'timestamp' }),
  runId: text('run_id').unique(),
  lastSeenAt: integer('last_seen_at', { mode: 'timestamp' }),
  trackedSeconds: integer('tracked_seconds'),
  endReason: text('end_reason', { enum: ['stopped', 'timeout'] }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().$onUpdateFn(() => new Date()),
}, (table) => ({
  lastSeenIdx: index('play_sessions_last_seen_idx').on(table.endedAt, table.lastSeenAt),
}));

export type PlaySession = typeof playSessions.$inferSelect;
export type NewPlaySession = typeof playSessions.$inferInsert;
