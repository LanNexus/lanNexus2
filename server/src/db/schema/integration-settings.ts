import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const integrationSettings = sqliteTable('integration_settings', {
  id: integer('id').primaryKey(),
  setupCompleted: integer('setup_completed', { mode: 'boolean' }).notNull().default(false),
  discordClientId: text('discord_client_id'),
  discordClientSecret: text('discord_client_secret'),
  discordRedirectUri: text('discord_redirect_uri'),
  steamGridDbApiKey: text('steam_grid_db_api_key'),
  rawgApiKey: text('rawg_api_key'),
  igdbClientId: text('igdb_client_id'),
  igdbClientSecret: text('igdb_client_secret'),
});
