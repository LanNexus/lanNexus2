CREATE TABLE `cloud_ticket_orders` (
	`event_id` text NOT NULL,
	`id` text NOT NULL,
	`username` text NOT NULL,
	`display_name` text NOT NULL,
	`created_at` text NOT NULL,
	`tickets` text NOT NULL,
	PRIMARY KEY(`event_id`, `id`),
	FOREIGN KEY (`event_id`) REFERENCES `cloud_ticket_sync`(`event_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `cloud_ticket_sync` (
	`event_id` text PRIMARY KEY NOT NULL,
	`origin` text NOT NULL,
	`synced_at` integer NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE cascade
);
