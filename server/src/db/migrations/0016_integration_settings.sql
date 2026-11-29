CREATE TABLE `integration_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`setup_completed` integer DEFAULT false NOT NULL,
	`discord_client_id` text,
	`discord_client_secret` text,
	`discord_redirect_uri` text,
	`steam_grid_db_api_key` text,
	`rawg_api_key` text,
	`igdb_client_id` text,
	`igdb_client_secret` text
);
