import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { servers } from './servers';

export const serverRcon = sqliteTable('server_rcon', {
  serverId: integer('server_id').primaryKey().references(() => servers.id, { onDelete: 'cascade' }),
  protocol: text('protocol').notNull(),
  port: integer('port').notNull(),
  password: text('password'),
});