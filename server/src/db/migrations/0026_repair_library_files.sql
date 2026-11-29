CREATE TABLE IF NOT EXISTS `library_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`os` text NOT NULL,
	`stored_filename` text NOT NULL,
	`original_filename` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `library_files_name_idx` ON `library_files` (`name`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `library_files_os_idx` ON `library_files` (`os`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `game_library_files` (
	`game_id` text NOT NULL,
	`library_file_id` integer NOT NULL,
	PRIMARY KEY(`game_id`, `library_file_id`),
	FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`library_file_id`) REFERENCES `library_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `game_library_files_file_idx` ON `game_library_files` (`library_file_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `server_library_files` (
	`server_id` integer NOT NULL,
	`library_file_id` integer NOT NULL,
	PRIMARY KEY(`server_id`, `library_file_id`),
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`library_file_id`) REFERENCES `library_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `server_library_files_file_idx` ON `server_library_files` (`library_file_id`);
