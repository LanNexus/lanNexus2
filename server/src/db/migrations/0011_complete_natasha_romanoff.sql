CREATE TABLE `server_readiness` (
	`server_id` integer PRIMARY KEY NOT NULL,
	`attempt_id` text NOT NULL,
	`deadline_ms` integer NOT NULL,
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade
);
