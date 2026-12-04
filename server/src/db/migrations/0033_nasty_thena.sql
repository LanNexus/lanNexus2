CREATE TABLE `server_script_reviews` (
	`server_id` integer NOT NULL,
	`operation` text NOT NULL,
	`needs_review` integer NOT NULL,
	PRIMARY KEY(`server_id`, `operation`),
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade
);
