PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_basic_credentials` (
	`hash` text PRIMARY KEY NOT NULL,
	`user_id` integer,
	`revoked` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_basic_credentials`("hash", "user_id", "revoked") SELECT "hash", "user_id", "revoked" FROM `basic_credentials`;--> statement-breakpoint
DROP TABLE `basic_credentials`;--> statement-breakpoint
ALTER TABLE `__new_basic_credentials` RENAME TO `basic_credentials`;--> statement-breakpoint
PRAGMA foreign_keys=ON;