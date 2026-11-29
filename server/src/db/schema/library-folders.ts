import { sql } from 'drizzle-orm';
import { type AnySQLiteColumn, integer, sqliteTable, text, uniqueIndex, index } from 'drizzle-orm/sqlite-core';

export const libraryFolders = sqliteTable('library_folders', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  parentId: integer('parent_id').references((): AnySQLiteColumn => libraryFolders.id, { onDelete: 'restrict' }),
  name: text('name').notNull(),
}, table => ({
  parentIdx: index('library_folders_parent_idx').on(table.parentId),
  siblingNameIdx: uniqueIndex('library_folders_sibling_name_idx').on(sql`coalesce(parent_id, 0)`, sql`name collate nocase`),
}));
