import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const cloudSettings = sqliteTable('cloud_settings', {
  id: integer('id').primaryKey(),
  url: text('url'),
  token: text('token'),
});
