ALTER TABLE `servers` ADD `source_repo_generation` text;--> statement-breakpoint
ALTER TABLE `servers` ADD `source_revision` integer;--> statement-breakpoint
ALTER TABLE `servers` ADD `source_revision_digest` text;--> statement-breakpoint
ALTER TABLE `games` ADD `source_repo_generation` text;--> statement-breakpoint
ALTER TABLE `games` ADD `source_revision` integer;--> statement-breakpoint
ALTER TABLE `games` ADD `source_revision_digest` text;