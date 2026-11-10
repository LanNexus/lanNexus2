CREATE TABLE `server_configs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`server_id` integer NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`filename` text NOT NULL,
	`path` text NOT NULL,
	`url` text NOT NULL,
	`size` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `server_configs_server_idx` ON `server_configs` (`server_id`);--> statement-breakpoint
CREATE TABLE `servers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`game_id` text NOT NULL,
	`agent_id` integer,
	`archive` text,
	`archive_checksum` text,
	`executable` text,
	`gamedig_type` text,
	`query_port` integer,
	`server_port` integer,
	`max_players` integer,
	`server_config` text,
	`status` text DEFAULT 'stopped' NOT NULL,
	`install_status` text DEFAULT 'idle' NOT NULL,
	`is_installed` integer DEFAULT false NOT NULL,
	`pid` integer,
	`current_players` integer,
	`auto_start` integer DEFAULT false NOT NULL,
	`install` text,
	`uninstall` text,
	`play` text,
	`stop` text,
	`query` text,
	`install_blockly` text,
	`uninstall_blockly` text,
	`play_blockly` text,
	`stop_blockly` text,
	`query_blockly` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `servers_game_agent_unique` ON `servers` (`game_id`,`agent_id`);--> statement-breakpoint
ALTER TABLE `agents` ADD `api_port` integer;