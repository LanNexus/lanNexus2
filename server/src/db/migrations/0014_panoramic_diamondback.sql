CREATE TABLE `library_files` (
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
CREATE INDEX `library_files_name_idx` ON `library_files` (`name`);--> statement-breakpoint
CREATE INDEX `library_files_os_idx` ON `library_files` (`os`);