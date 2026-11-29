CREATE TABLE `library_folders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`parent_id` integer,
	`name` text NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `library_folders`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `library_folders_parent_idx` ON `library_folders` (`parent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `library_folders_sibling_name_idx` ON `library_folders` (coalesce(parent_id, 0), name COLLATE NOCASE);--> statement-breakpoint
ALTER TABLE `library_files` ADD `folder_id` integer REFERENCES library_folders(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX `library_files_folder_idx` ON `library_files` (`folder_id`);
