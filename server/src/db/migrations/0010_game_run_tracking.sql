ALTER TABLE `play_sessions` ADD `run_id` text;--> statement-breakpoint
ALTER TABLE `play_sessions` ADD `last_seen_at` integer;--> statement-breakpoint
ALTER TABLE `play_sessions` ADD `tracked_seconds` integer;--> statement-breakpoint
ALTER TABLE `play_sessions` ADD `end_reason` text;--> statement-breakpoint
CREATE UNIQUE INDEX `play_sessions_run_id_unique` ON `play_sessions` (`run_id`);--> statement-breakpoint
CREATE INDEX `play_sessions_last_seen_idx` ON `play_sessions` (`ended_at`,`last_seen_at`);