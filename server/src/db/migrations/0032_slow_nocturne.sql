CREATE TABLE `server_rcon` (
	`server_id` integer PRIMARY KEY NOT NULL,
	`protocol` text NOT NULL,
	`port` integer NOT NULL,
	`password` text,
	FOREIGN KEY (`server_id`) REFERENCES `servers`(`id`) ON UPDATE no action ON DELETE cascade
);
