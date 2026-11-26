import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { games } from './games';
import { libraryFiles } from './library-files';
import { servers } from './servers';

export const gameLibraryFiles = sqliteTable('game_library_files', {
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  libraryFileId: integer('library_file_id').notNull().references(() => libraryFiles.id, { onDelete: 'cascade' }),
}, table => ({
  pk: primaryKey({ columns: [table.gameId, table.libraryFileId] }),
  fileIdx: index('game_library_files_file_idx').on(table.libraryFileId),
}));

export const serverLibraryFiles = sqliteTable('server_library_files', {
  serverId: integer('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  libraryFileId: integer('library_file_id').notNull().references(() => libraryFiles.id, { onDelete: 'cascade' }),
}, table => ({
  pk: primaryKey({ columns: [table.serverId, table.libraryFileId] }),
  fileIdx: index('server_library_files_file_idx').on(table.libraryFileId),
}));
