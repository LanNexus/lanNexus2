import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { events } from './events';
import type { CloudTicketOrder } from '@/modules/cloud/cloud-ticket-orders.validation';

export const cloudTicketSync = sqliteTable('cloud_ticket_sync', {
  eventId: text('event_id').primaryKey().references(() => events.id, { onDelete: 'cascade' }),
  origin: text('origin').notNull(),
  syncedAt: integer('synced_at', { mode: 'timestamp_ms' }).notNull(),
});

export const cloudTicketOrders = sqliteTable('cloud_ticket_orders', {
  eventId: text('event_id').notNull().references(() => cloudTicketSync.eventId, { onDelete: 'cascade' }),
  id: text('id').notNull(),
  username: text('username').notNull(),
  displayName: text('display_name').notNull(),
  createdAt: text('created_at').notNull(),
  tickets: text('tickets', { mode: 'json' }).$type<CloudTicketOrder['tickets']>().notNull(),
}, table => [primaryKey({ columns: [table.eventId, table.id] })]);
