/// <reference types="bun" />
import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { identityPasswordOptions, type ReplicaAccount } from '@lannexus/cloud-identity';

export const secret = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const hashPassword = (value: string) => Bun.password.hash(value, identityPasswordOptions);
export const MAX_CLOUD_ACCOUNTS = 10_000;
export type CloudAccount = ReplicaAccount & { disabled: number; discordPasswordPending: number };

export function openIdentityDb(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, 'a', 0o600));
  chmodSync(path, 0o600);
  const db = new Database(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, displayName TEXT NOT NULL, verifier TEXT NOT NULL,
      usernameVersion INTEGER NOT NULL DEFAULT 0, displayNameVersion INTEGER NOT NULL DEFAULT 0,
      verifierVersion INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS replicas (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, tokenHash TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS enrollments (
      replicaId TEXT NOT NULL REFERENCES replicas(id) ON DELETE CASCADE,
      accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      PRIMARY KEY (replicaId, accountId)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      tokenHash TEXT PRIMARY KEY, accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expiresAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS identity_sessions_account ON sessions(accountId);
    CREATE TABLE IF NOT EXISTS link_codes (
      codeHash TEXT PRIMARY KEY, accountId TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
      replicaId TEXT NOT NULL REFERENCES replicas(id) ON DELETE CASCADE,
      expiresAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sign_in_requests (
      id TEXT PRIMARY KEY, replicaId TEXT NOT NULL REFERENCES replicas(id) ON DELETE CASCADE,
      callback TEXT NOT NULL, state TEXT NOT NULL, challenge TEXT NOT NULL, expiresAt INTEGER NOT NULL,
      codeHash TEXT UNIQUE, accountId TEXT REFERENCES accounts(id) ON DELETE CASCADE, verifierVersion INTEGER
    );
    CREATE INDEX IF NOT EXISTS identity_sign_in_replica ON sign_in_requests(replicaId);
    CREATE TABLE IF NOT EXISTS lan_session_requests (
      id TEXT PRIMARY KEY, replicaId TEXT NOT NULL REFERENCES replicas(id) ON DELETE CASCADE,
      callback TEXT NOT NULL, expiresAt INTEGER NOT NULL, browserHash TEXT, relayHash TEXT,
      codeHash TEXT, accountId TEXT REFERENCES accounts(id) ON DELETE CASCADE, verifierVersion INTEGER
    );
    CREATE INDEX IF NOT EXISTS identity_lan_session_replica ON lan_session_requests(replicaId);
    CREATE TABLE IF NOT EXISTS discord_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), clientId TEXT, clientSecret TEXT, redirectUri TEXT, revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS discord_links (
      discordId TEXT PRIMARY KEY, accountId TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS discord_oauth_requests (
      stateHash TEXT PRIMARY KEY, verifier TEXT NOT NULL, expiresAt INTEGER NOT NULL, revision INTEGER NOT NULL,
      lanSignIn TEXT, linkAccountId TEXT REFERENCES accounts(id) ON DELETE CASCADE, linkSessionHash TEXT
    );
  `);
  db.transaction(() => {
    const version = db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version;
    if (version < 1) {
      db.exec(`
        ALTER TABLE accounts ADD COLUMN email TEXT NOT NULL DEFAULT '';
        ALTER TABLE accounts ADD COLUMN emailVersion INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE accounts ADD COLUMN avatar TEXT NOT NULL DEFAULT '';
        ALTER TABLE accounts ADD COLUMN avatarVersion INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE accounts ADD COLUMN themeMode TEXT NOT NULL DEFAULT 'system';
        ALTER TABLE accounts ADD COLUMN themeModeVersion INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version = 1;
      `);
    }
    if (version < 2) {
      db.exec(`
        ALTER TABLE accounts ADD COLUMN discordPasswordPending INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version = 2;
      `);
    }
    if (version < 3) {
      db.exec(`
        ALTER TABLE discord_oauth_requests ADD COLUMN allowSeparateAccount INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version = 3;
      `);
    }
    if (version < 4) {
      db.exec(`
        CREATE TABLE ticket_orders (
          id TEXT PRIMARY KEY,
          accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          eventId TEXT NOT NULL,
          eventName TEXT NOT NULL,
          eventStartDate TEXT,
          createdAt TEXT NOT NULL,
          tickets TEXT NOT NULL,
          UNIQUE (accountId, eventId)
        );
        CREATE INDEX ticket_orders_event ON ticket_orders(eventId, createdAt);
        PRAGMA user_version = 4;
      `);
    }
    if (version < 5) {
      db.exec(`
        CREATE INDEX ticket_orders_event_cursor ON ticket_orders(eventId, id);
        PRAGMA user_version = 5;
      `);
    }
  }).immediate();
  return db;
}

export function clearCloudSessions(db: Database, id: string) {
  db.run('DELETE FROM sessions WHERE accountId = ?', [id]);
  db.run('DELETE FROM link_codes WHERE accountId = ?', [id]);
  db.run('DELETE FROM sign_in_requests WHERE accountId = ?', [id]);
  db.run('DELETE FROM lan_session_requests WHERE accountId = ?', [id]);
}
