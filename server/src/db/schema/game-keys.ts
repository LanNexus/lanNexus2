import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import { games } from './games';
import { users } from './users';

export const gameKeys = sqliteTable('game_keys', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  claimedBy: integer('claimed_by').references(() => users.id, { onDelete: 'set null' }),
  claimedAt: integer('claimed_at', { mode: 'timestamp' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
});

export type GameKey = typeof gameKeys.$inferSelect;
export type NewGameKey = typeof gameKeys.$inferInsert;
