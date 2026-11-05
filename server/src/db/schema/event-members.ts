import { sqliteTable, text, integer, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { events } from './events';
import { users } from './users';

export const eventMembers = sqliteTable('event_members', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
}, (table) => ({
  uniqueEventUser: uniqueIndex('event_members_event_user_unique').on(table.eventId, table.userId),
}));

export type EventMember = typeof eventMembers.$inferSelect;
export type NewEventMember = typeof eventMembers.$inferInsert;
