ALTER TABLE `servers` ADD `source_repo_id` integer;--> statement-breakpoint
ALTER TABLE `servers` ADD `source_server_id` text;--> statement-breakpoint
CREATE INDEX `servers_source_idx` ON `servers` (`source_repo_id`,`source_server_id`);