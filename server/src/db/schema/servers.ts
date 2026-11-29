import { sqliteTable, text, integer, uniqueIndex, index } from 'drizzle-orm/sqlite-core';
import { games } from './games';
import { agents } from './agents';
import type { ServerConfigField } from '@/modules/servers/servers.config';

/**
 * A game server instance: a game linked to an agent (a host machine) plus the
 * archive and configuration needed to install and run the dedicated server.
 * A game may have several servers (one per agent) forming a pool.
 */
export const servers = sqliteTable('servers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  description: text('description'),
  // True when `name` was derived from the game name and should follow renames.
  nameAuto: integer('name_auto', { mode: 'boolean' }).notNull().default(false),
  gameId: text('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
  // Nullable for unassigned servers; set null when the agent is deleted.
  agentId: integer('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  // Provenance for servers imported from a remote repo. No foreign key on
  // purpose: deleting a repo must not mutate imported server history.
  sourceRepoId: integer('source_repo_id'),
  sourceServerId: text('source_server_id'),
  archive: text('archive'),
  archiveChecksum: text('archive_checksum'),
  executable: text('executable'),
  steamAppId: text('steam_app_id'),
  gamedigType: text('gamedig_type'),
  queryPort: integer('query_port'),
  serverPort: integer('server_port'),
  maxPlayers: integer('max_players'),
  serverConfig: text('server_config', { mode: 'json' }).$type<Record<string, unknown>>(),
  serverConfigFields: text('server_config_fields', { mode: 'json' }).$type<ServerConfigField[]>(),
  status: text('status').notNull().default('stopped'),
  installStatus: text('install_status').notNull().default('idle'),
  isInstalled: integer('is_installed', { mode: 'boolean' }).notNull().default(false),
  pid: integer('pid'),
  currentPlayers: integer('current_players'),
  autoStart: integer('auto_start', { mode: 'boolean' }).notNull().default(false),
  // Per-server script overrides. When null, the game's script is used.
  install: text('install'),
  uninstall: text('uninstall'),
  play: text('play'),
  stop: text('stop'),
  query: text('query'),
  installBlockly: text('install_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  uninstallBlockly: text('uninstall_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  playBlockly: text('play_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  stopBlockly: text('stop_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  queryBlockly: text('query_blockly', { mode: 'json' }).$type<Record<string, unknown>>(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().$onUpdateFn(() => new Date()),
}, (table) => ({
  // One server per (game, agent) pairing. SQLite treats NULLs as distinct, so
  // multiple unassigned servers per game are still allowed.
  gameAgentUnique: uniqueIndex('servers_game_agent_unique').on(table.gameId, table.agentId),
  sourceIdx: index('servers_source_idx').on(table.sourceRepoId, table.sourceServerId),
}));

/**
 * Config files downloadable by the `download_server_config` block during a
 * server install. Each row is one file stored under /uploads/servers/configs.
 */
export const serverConfigs = sqliteTable('server_configs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  serverId: integer('server_id').notNull().references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  filename: text('filename').notNull(),
  path: text('path').notNull(),
  url: text('url').notNull(),
  size: integer('size'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().$defaultFn(() => new Date()),
}, (table) => ({
  serverIdx: index('server_configs_server_idx').on(table.serverId),
}));

export type Server = typeof servers.$inferSelect;
export type NewServer = typeof servers.$inferInsert;
export type ServerConfig = typeof serverConfigs.$inferSelect;
export type NewServerConfig = typeof serverConfigs.$inferInsert;
