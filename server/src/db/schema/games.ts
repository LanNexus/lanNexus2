import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

export const games = sqliteTable('games', {
  id: text('id').primaryKey(),
  steamGridDbId: text('steam_grid_db_id'),
  steamAppId: text('steam_app_id'),
  rawgId: text('rawg_id'),
  igdbId: text('igdb_id'),
  // Provenance for games imported from a remote repo. No foreign key on
  // purpose: deleting a repo must not mutate imported game history.
  sourceRepoId: integer('source_repo_id'),
  sourceGameId: text('source_game_id'),
  sourceRepoGeneration: text('source_repo_generation'),
  sourceRevision: integer('source_revision'),
  sourceRevisionDigest: text('source_revision_digest'),
  name: text('name').notNull(),
  description: text('description'),
  icon: text('icon'),
  logo: text('logo'),
  headerImage: text('header_image'),
  imageCard: text('image_card'),
  heroImage: text('hero_image'),
  type: text('type').notNull(),
  platform: text('platform', { enum: ['steam', 'archive'] }).notNull().default('archive'),
  status: text('status').notNull().default('Draft'),
  needsKey: integer('needs_key', { mode: 'boolean' }).notNull().default(false),
  executable: text('executable'),
  executables: text('executables', { mode: 'json' }).$type<string[]>(),
  archive: text('archive'),
  // GameDig protocol type (e.g. 'minecraft', 'valve', 'tf2') for server
  // status queries. Nullable — only games with a known protocol are
  // queryable. Mirrors the gamedig_type variable in GAME_RUN_SCRIPTS.md.
  gamedigType: text('gamedig_type'),
  queryPort: integer('query_port'),
  // Run scripts — JavaScript source strings executed by the Agent
  install: text('install'),
  uninstall: text('uninstall'),
  prePlay: text('pre_play'),
  play: text('play'),
  join: text('join'),
  stop: text('stop'),
  query: text('query'),
  // Blockly workspace JSON for visual editing of each script
  installBlockly: text('install_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  uninstallBlockly: text('uninstall_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  prePlayBlockly: text('pre_play_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  playBlockly: text('play_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  joinBlockly: text('join_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  stopBlockly: text('stop_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  queryBlockly: text('query_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().$onUpdateFn(() => new Date()),
}, (table) => ({
  sourceIdx: index('games_source_idx').on(table.sourceRepoId, table.sourceGameId),
}));

export type Game = typeof games.$inferSelect;
export type NewGame = typeof games.$inferInsert;
