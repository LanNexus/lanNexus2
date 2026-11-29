import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import type { EventTicketType } from '@/modules/events/events.validation';

export const events = sqliteTable('events', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  venue: text('venue'),
  prices: text('prices'),
  ticketTypes: text('ticket_types', { mode: 'json' }).$type<EventTicketType[]>(),
  logoUrl: text('logo_url'),
  startDate: integer('start_date', { mode: 'timestamp' }).notNull(),
  endDate: integer('end_date', { mode: 'timestamp' }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().$onUpdateFn(() => new Date()),
});

export type Event = typeof events.$inferSelect;
export type NewEvent = typeof events.$inferInsert;
