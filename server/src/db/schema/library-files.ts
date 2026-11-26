import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

export const libraryFiles = sqliteTable('library_files', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  description: text('description').notNull(),
  os: text('os', { enum: ['windows', 'linux', 'macos', 'any'] }).notNull(),
  storedFilename: text('stored_filename').notNull(),
  originalFilename: text('original_filename').notNull(),
  size: integer('size').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
}, table => ({
  nameIdx: index('library_files_name_idx').on(table.name),
  osIdx: index('library_files_os_idx').on(table.os),
}));

export type LibraryFile = typeof libraryFiles.$inferSelect;
export type NewLibraryFile = typeof libraryFiles.$inferInsert;
