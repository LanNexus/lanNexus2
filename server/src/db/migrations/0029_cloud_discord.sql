ALTER TABLE `integration_settings` ADD `cloud_discord_client_id` text;--> statement-breakpoint
ALTER TABLE `integration_settings` ADD `cloud_discord_client_secret` text;--> statement-breakpoint
ALTER TABLE `integration_settings` ADD `cloud_discord_managed` integer DEFAULT false NOT NULL;