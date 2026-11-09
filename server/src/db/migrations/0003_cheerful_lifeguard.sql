CREATE TABLE `basic_credentials` (
	`hash` text PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`revoked` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `desktop_logins` (
	`id` text PRIMARY KEY NOT NULL,
	`poll_hash` text NOT NULL,
	`approval_hash` text,
	`oauth_state` text,
	`expires_at` integer NOT NULL,
	`last_poll_at` integer,
	`status` text DEFAULT 'pending' NOT NULL,
	`user_id` integer,
	`display_name` text NOT NULL,
	`avatar_options` text,
	`reconnect_hash` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `server_identity` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text,
	`password_hash` text,
	`display_name` text,
	`avatar_options` text,
	`theme_mode` text DEFAULT 'system' NOT NULL,
	`role` text DEFAULT 'user' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_users`("id", "email", "password_hash", "display_name", "avatar_options", "theme_mode", "role", "created_at", "updated_at") SELECT "id", "email", "password_hash", "display_name", "avatar_options", "theme_mode", "role", "created_at", "updated_at" FROM `users`;--> statement-breakpoint
DROP TABLE `users`;--> statement-breakpoint
ALTER TABLE `__new_users` RENAME TO `users`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `kind` text DEFAULT 'web' NOT NULL;