import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { IdentityField, ReplicaAccount } from '@lannexus/cloud-identity';
import { users } from './users';

export type PendingIdentityEdits = Partial<Record<IdentityField, {
  version: number;
  value: string;
  sent?: true;
  next?: string;
}>>;

export const cloudIdentityPair = sqliteTable('cloud_identity_pair', {
  id: integer('id').primaryKey(),
  origin: text('origin').notNull(),
  pair: text('pair').notNull(),
});

export const cloudIdentities = sqliteTable('cloud_identities', {
  id: text('id').primaryKey(),
  userId: integer('user_id').unique().references(() => users.id, { onDelete: 'set null' }),
  username: text('username'),
  account: text('account', { mode: 'json' }).$type<ReplicaAccount>(),
  pending: text('pending', { mode: 'json' }).$type<PendingIdentityEdits>(),
  pendingDeletion: integer('pending_deletion', { mode: 'boolean' }).notNull().default(false),
  conflicts: text('conflicts', { mode: 'json' }).$type<IdentityField[]>(),
}, table => ({
  usernameIndex: index('cloud_identities_username_idx').on(table.username),
}));

export type CloudIdentity = typeof cloudIdentities.$inferSelect;
