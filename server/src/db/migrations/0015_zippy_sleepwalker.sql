CREATE TABLE `game_library_files` (
	`game_id` text NOT NULL,
	`library_file_id` integer NOT NULL,
	PRIMARY KEY(`game_id`, `library_file_id`),
	FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`library_file_id`) REFERENCES `library_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `game_library_files_file_idx` ON `game_library_files` (`library_file_id`);--> statement-breakpoint
CREATE TABLE `server_library_files` (
	`server_id` integer NOT NULL,
	`library_file_id` integer NOT NULL,
	PRIMARY KEY(`server_id`, `library_file_id`),
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`library_file_id`) REFERENCES `library_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `server_library_files_file_idx` ON `server_library_files` (`library_file_id`);