import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import { libraryFolders } from '@/db/schema/library-folders';

export const libraryFiles = sqliteTable('library_files', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  folderId: integer('folder_id').references(() => libraryFolders.id, { onDelete: 'set null' }),
  sourceUrl: text('source_url'),
  notForDistribution: integer('not_for_distribution', { mode: 'boolean' }).notNull().default(false),
  name: text('name').notNull(),
  description: text('description').notNull(),
  os: text('os', { enum: ['windows', 'linux', 'macos', 'any'] }).notNull(),
  storedFilename: text('stored_filename').notNull(),
  originalFilename: text('original_filename').notNull(),
  size: integer('size').notNull(),
  sha1: text('sha1'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
}, table => ({
  nameIdx: index('library_files_name_idx').on(table.name),
  osIdx: index('library_files_os_idx').on(table.os),
  folderIdx: index('library_files_folder_idx').on(table.folderId),
}));

export type LibraryFile = typeof libraryFiles.$inferSelect;
export type NewLibraryFile = typeof libraryFiles.$inferInsert;
