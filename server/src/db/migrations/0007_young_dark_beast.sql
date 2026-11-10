ALTER TABLE `agents` ADD `hostname` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `token` text;--> statement-breakpoint
CREATE UNIQUE INDEX `agents_token_unique` ON `agents` (`token`);