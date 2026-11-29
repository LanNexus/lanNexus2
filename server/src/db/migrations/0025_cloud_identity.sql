CREATE TABLE `cloud_identities` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` integer,
	`username` text,
	`account` text,
	`pending` text,
	`conflicts` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cloud_identities_user_id_unique` ON `cloud_identities` (`user_id`);--> statement-breakpoint
CREATE INDEX `cloud_identities_username_idx` ON `cloud_identities` (`username`);--> statement-breakpoint
CREATE TABLE `cloud_identity_pair` (
	`id` integer PRIMARY KEY NOT NULL,
	`origin` text NOT NULL,
	`pair` text NOT NULL
);
