import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import { users } from '@/db/schema/users';

export const serverIdentity = sqliteTable('server_identity', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const basicCredentials = sqliteTable('basic_credentials', {
  hash: text('hash').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  revoked: integer('revoked', { mode: 'boolean' }).notNull().default(false),
});

export const desktopLogins = sqliteTable('desktop_logins', {
  id: text('id').primaryKey(),
  pollHash: text('poll_hash').notNull(),
  approvalHash: text('approval_hash'),
  oauthState: text('oauth_state'),
  oauthCodeVerifier: text('oauth_code_verifier'),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  lastPollAt: integer('last_poll_at', { mode: 'timestamp_ms' }),
  status: text('status', { enum: ['pending', 'approved', 'denied', 'consumed'] }).notNull().default('pending'),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
  displayName: text('display_name').notNull(),
  avatarOptions: text('avatar_options', { mode: 'json' }).$type<Record<string, unknown>>(),
  reconnectHash: text('reconnect_hash'),
});
