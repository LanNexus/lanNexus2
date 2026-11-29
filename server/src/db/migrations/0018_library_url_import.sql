ALTER TABLE `library_files` ADD `source_url` text;--> statement-breakpoint
ALTER TABLE `library_files` ADD `not_for_distribution` integer DEFAULT false NOT NULL;