import { mysqlTable, varchar, text, boolean, timestamp, json } from 'drizzle-orm/mysql-core';

export const games = mysqlTable('games', {
  id: varchar('id', { length: 36 }).primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  description: text('description'),
  icon: varchar('icon', { length: 500 }),
  logo: varchar('logo', { length: 500 }),
  headerImage: varchar('header_image', { length: 500 }),
  imageCard: varchar('image_card', { length: 500 }),
  heroImage: varchar('hero_image', { length: 500 }),
  type: varchar('type', { length: 50 }).notNull(),
  status: varchar('status', { length: 50 }).notNull().default('Draft'),
  needsKey: boolean('needs_key').notNull().default(false),
  executable: varchar('executable', { length: 255 }),
  executables: json('executables').$type<string[]>(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow().onUpdateNow(),
});

export type Game = typeof games.$inferSelect;
export type NewGame = typeof games.$inferInsert;
