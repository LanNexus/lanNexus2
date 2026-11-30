import { and, count, eq, gt, inArray, isNotNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { cloudIdentities, cloudIdentityPair, sessions, users } from '@/db/schema';
import type { CloudIdentity, PendingIdentityEdits } from '@/db/schema/cloud-identity';
import type { User } from '@/db/schema/users';
import { env } from '@/config';
import { BadGatewayError, ConflictError, ForbiddenError, UnauthorizedError } from '@/shared/errors';
import {
  avatarSchema, emailSchema, identityFields, MAX_SYNC_DELETIONS, MAX_SYNC_EDITS, syncResponse, themeSchema,
  type IdentityEdit, type IdentityField, type ReplicaAccount,
} from '@lannexus/cloud-identity';

function binding() {
  return db.select().from(cloudIdentityPair).where(eq(cloudIdentityPair.id, 1)).get();
}

export function identityEnabled() {
  return cloudRegistrationRequired() && (binding()?.origin ?? env.CLOUD_IDENTITY_URL) === env.CLOUD_IDENTITY_URL;
}

export function cloudRegistrationRequired() {
  return Boolean(env.CLOUD_IDENTITY_URL && env.CLOUD_IDENTITY_TOKEN);
}

export function requireLocalRegistration() {
  if (cloudRegistrationRequired()) throw new ForbiddenError('Create new accounts on Cloud for this LAN');
}

export function cloudHandoffCallback() {
  const url = new URL(`${env.API_PREFIX}/auth/cloud/callback`, env.FRONTEND_URL);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return url.protocol === 'https:' || (url.protocol === 'http:' && loopback) ? url : null;
}

const SYNC_INTERVAL_MS = 10_000;
let lastSyncAt: number | undefined;
let lastSyncSucceeded = false;

export function cloudIdentityOnline() {
  return lastSyncSucceeded && lastSyncAt !== undefined && Date.now() - lastSyncAt < 3 * SYNC_INTERVAL_MS;
}

export function identitySyncStatus() {
  const enabled = identityEnabled();
  return {
    enabled,
    cachedAccounts: enabled
      ? db.select({ total: count() }).from(cloudIdentities).where(isNotNull(cloudIdentities.account)).get()!.total
      : 0,
    lastSyncAt: enabled && lastSyncAt !== undefined ? new Date(lastSyncAt).toISOString() : null,
  };
}

export function identityForUser(userId: number) {
  return db.select().from(cloudIdentities).where(eq(cloudIdentities.userId, userId)).get();
}

const identityDefaults: Partial<Record<IdentityField, string>> = { email: '', avatar: '', themeMode: 'system' };

export function effectiveIdentityValue(row: CloudIdentity, field: IdentityField) {
  const edit = row.pending?.[field];
  return row.account ? edit?.next ?? edit?.value ?? row.account[field] ?? identityDefaults[field] : undefined;
}

export function mirroredCloudProfile(row: CloudIdentity) {
  const avatar = effectiveIdentityValue(row, 'avatar');
  return {
    displayName: effectiveIdentityValue(row, 'displayName'),
    themeMode: row.account?.themeMode === undefined && !row.pending?.themeMode ? undefined : effectiveIdentityValue(row, 'themeMode'),
    avatarOptions: row.account?.avatar === undefined && !row.pending?.avatar
      ? undefined : avatar ? JSON.parse(avatar) as Record<string, unknown> : null,
  };
}

export function seedCloudProfile(user: User, account: ReplicaAccount): PendingIdentityEdits {
  const pending: PendingIdentityEdits = {};
  const email = emailSchema.safeParse(user.email ?? '');
  const avatar = avatarSchema.safeParse(user.avatarOptions ? JSON.stringify(user.avatarOptions) : '');
  const theme = themeSchema.safeParse(user.themeMode);
  if (!account.emailVersion && !account.email && email.success && email.data) pending.email = { value: email.data, version: 0 };
  if (!account.avatarVersion && !account.avatar && avatar.success && avatar.data) pending.avatar = { value: avatar.data, version: 0 };
  if (!account.themeModeVersion && account.themeMode === 'system' && theme.success && theme.data !== 'system') {
    pending.themeMode = { value: theme.data, version: 0 };
  }
  return pending;
}

export function publicIdentity(row: CloudIdentity | undefined) {
  return row?.account ? {
    username: row.account.username,
    ...mirroredCloudProfile(row),
    email: effectiveIdentityValue(row, 'email') ?? '',
    pendingUsername: row.pending?.username?.next ?? row.pending?.username?.value ?? null,
    pending: Boolean(row.pending),
    conflicts: row.conflicts?.map(field => field === 'verifier' ? 'password' : field) ?? [],
  } : null;
}

export function queueIdentityEdits(userId: number, values: Partial<Record<IdentityField, string>>, sessionId: string, verifiedHash?: string) {
  db.transaction(tx => {
    const row = identityForUser(userId);
    if (!row?.account || !identityEnabled()) throw new ForbiddenError('Cloud account is not available on this LAN');
    if (!tx.select({ id: sessions.id }).from(sessions).where(and(
      eq(sessions.id, sessionId), eq(sessions.userId, userId), gt(sessions.expiresAt, new Date()),
    )).get()) {
      throw new UnauthorizedError('Sign in again');
    }
    if (verifiedHash !== undefined && effectiveIdentityValue(row, 'verifier') !== verifiedHash) {
      throw new ConflictError('Password changed while saving. Sign in again.');
    }
    const pending = { ...row.pending };
    let conflicts = row.conflicts ?? [];
    for (const field of identityFields) {
      const value = values[field];
      if (value === undefined) continue;
      conflicts = conflicts.filter(conflict => conflict !== field);
      const previous = pending[field];
      if (previous?.sent) {
        pending[field] = { ...previous, next: value === previous.value ? undefined : value };
      } else if (value === row.account[field]) {
        delete pending[field];
      } else {
        pending[field] = { value, version: row.account[`${field}Version`] ?? 0 };
      }
    }
    tx.update(cloudIdentities).set({ pending: Object.keys(pending).length ? pending : null, conflicts }).where(eq(cloudIdentities.id, row.id)).run();
    const next = { ...row, pending };
    tx.update(users).set(mirroredCloudProfile(next)).where(eq(users.id, userId)).run();
    if (values.verifier !== undefined) tx.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, sessionId))).run();
  }, { behavior: 'immediate' });
  void syncCloudIdentity().catch(() => undefined);
}

async function cloudRequest(operation: 'sync' | 'link' | 'handoff', payload: object) {
  if (!identityEnabled()) throw new ForbiddenError('Cloud sign-in is not enabled');
  const response = await fetch(new URL(`/api/v1/identity/${operation}`, env.CLOUD_IDENTITY_URL!), {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CLOUD_IDENTITY_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  }).catch(() => { throw new BadGatewayError('Cannot reach Cloud accounts'); });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    if (operation === 'link' && response.status === 403) throw new ForbiddenError('Invalid or expired code for this LAN');
    throw new BadGatewayError('Cloud rejected the LAN account connection');
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 12 * 1024 * 1024) throw new Error('Response too large');
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts, size).toString('utf8')) as unknown;
  } catch {
    throw new BadGatewayError('Invalid Cloud accounts response');
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function outgoingEdits() {
  const edits: IdentityEdit[] = [];
  db.transaction(tx => {
    const rows = tx.select().from(cloudIdentities).where(isNotNull(cloudIdentities.pending)).limit(MAX_SYNC_EDITS).all();
    for (const row of rows) {
      const pending = row.pending!;
      for (const field of identityFields) {
        const edit = pending[field];
        if (!edit || edits.length === MAX_SYNC_EDITS) continue;
        edit.sent = true;
        edits.push({ id: row.id, field, value: edit.value, version: edit.version });
      }
      tx.update(cloudIdentities).set({ pending }).where(eq(cloudIdentities.id, row.id)).run();
      if (edits.length === MAX_SYNC_EDITS) break;
    }
  }, { behavior: 'immediate' });
  return edits;
}

function reconcile(row: CloudIdentity, account: ReplicaAccount | null, outcomes: Map<IdentityField, boolean> | undefined) {
  const pending: PendingIdentityEdits = { ...row.pending };
  const conflicts = new Set(row.conflicts ?? []);
  for (const field of identityFields) {
    const edit = pending[field];
    if (!edit) continue;
    const accepted = outcomes?.get(field);
    if (!account || accepted === false) {
      conflicts.add(field);
      delete pending[field];
    } else if (accepted === true) {
      delete pending[field];
      if (edit.next !== undefined && edit.next !== account[field]) {
        pending[field] = { value: edit.next, version: account[`${field}Version`] };
      }
    }
  }
  return {
    ...row, account, username: account?.username ?? null,
    pending: Object.keys(pending).length ? pending : null, conflicts: [...conflicts],
  };
}

function sameAccountVersion(previous: ReplicaAccount | null, next: ReplicaAccount | null) {
  return previous && next && identityFields.every(field => previous[`${field}Version`] === next[`${field}Version`]);
}

async function sync() {
  if (!identityEnabled()) return;
  const pair = binding()?.pair;
  const edits = pair ? outgoingEdits() : [];
  const deletions = pair
    ? db.select({ id: cloudIdentities.id }).from(cloudIdentities).where(eq(cloudIdentities.pendingDeletion, true))
      .limit(MAX_SYNC_DELETIONS).all().map(({ id }) => id)
    : [];
  const parsed = syncResponse.safeParse(await cloudRequest('sync', { pair, edits, ...(deletions.length ? { deletions } : {}) }));
  if (!parsed.success || parsed.data.accepted.length !== edits.length || (pair && pair !== parsed.data.pair)) {
    throw new BadGatewayError('Cloud account pairing does not match');
  }
  const { accounts, accepted } = parsed.data;
  const byId = new Map(accounts.map(account => [account.id, account]));
  if (deletions.some(id => byId.has(id))) throw new BadGatewayError('Cloud did not confirm account removal from this LAN');
  const outcomes = new Map<string, Map<IdentityField, boolean>>();
  edits.forEach(({ id, field }, index) => {
    const fields = outcomes.get(id) ?? new Map<IdentityField, boolean>();
    fields.set(field, accepted[index]!);
    outcomes.set(id, fields);
  });
  db.transaction(tx => {
    if (!pair) tx.insert(cloudIdentityPair).values({ id: 1, origin: env.CLOUD_IDENTITY_URL!, pair: parsed.data.pair }).run();
    // A deletion can be queued during the network request. Never re-cache that account from an older snapshot.
    const pendingDeletions = tx.select({ id: cloudIdentities.id }).from(cloudIdentities)
      .where(eq(cloudIdentities.pendingDeletion, true)).all();
    for (const { id } of pendingDeletions) byId.delete(id);
    const existing = tx.select().from(cloudIdentities).where(isNotNull(cloudIdentities.account)).all();
    for (const row of existing) {
      const account = byId.get(row.id) ?? null;
      byId.delete(row.id);
      if (!row.pending && sameAccountVersion(row.account, account)) continue;
      const next = reconcile(row, account, outcomes.get(row.id));
      if (next.account && row.userId !== null && row.account?.emailVersion === undefined) {
        const user = tx.select().from(users).where(eq(users.id, row.userId)).get();
        if (user) {
          const pending = { ...seedCloudProfile(user, next.account), ...next.pending };
          if (Object.keys(pending).length) next.pending = pending;
        }
      }
      tx.update(cloudIdentities).set({
        username: next.username, account: next.account, pending: next.pending, conflicts: next.conflicts,
      }).where(eq(cloudIdentities.id, row.id)).run();
      if (row.userId === null) continue;
      const displayName = effectiveIdentityValue(next, 'displayName');
      if (displayName !== undefined && (['displayName', 'themeMode', 'avatar'] as const).some(field =>
        effectiveIdentityValue(next, field) !== effectiveIdentityValue(row, field))) {
        tx.update(users).set(mirroredCloudProfile(next)).where(eq(users.id, row.userId)).run();
      }
      if (effectiveIdentityValue(row, 'verifier') !== effectiveIdentityValue(next, 'verifier')) {
        tx.delete(sessions).where(eq(sessions.userId, row.userId)).run();
      }
    }
    for (const account of byId.values()) {
      const values = { username: account.username, account };
      tx.insert(cloudIdentities).values({ id: account.id, ...values })
        .onConflictDoUpdate({ target: cloudIdentities.id, set: values }).run();
      const linked = tx.select({ userId: cloudIdentities.userId }).from(cloudIdentities).where(eq(cloudIdentities.id, account.id)).get();
      if (linked?.userId != null) {
        tx.update(users).set(mirroredCloudProfile({
          id: account.id, userId: linked.userId, ...values, conflicts: null, pending: null, pendingDeletion: false,
        }))
          .where(eq(users.id, linked.userId)).run();
      }
    }
    if (deletions.length) tx.delete(cloudIdentities).where(inArray(cloudIdentities.id, deletions)).run();
  }, { behavior: 'immediate' });
  lastSyncAt = Date.now();
  lastSyncSucceeded = true;
}

let syncing: Promise<void> | undefined;
export function syncCloudIdentity() {
  return syncing ??= sync().catch(error => {
    lastSyncSucceeded = false;
    throw error;
  }).finally(() => { syncing = undefined; });
}

export function startCloudIdentitySync() {
  const run = () => { void syncCloudIdentity().catch(() => undefined); };
  run();
  const timer = setInterval(run, SYNC_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

export async function redeemCloudLink(code: string) {
  await syncCloudIdentity();
  const pair = binding()?.pair;
  if (!pair) throw new BadGatewayError('Cloud accounts have not synced to this LAN');
  const parsed = z.object({ pair: z.string().uuid(), accountId: z.string().uuid() }).safeParse(await cloudRequest('link', { pair, code }));
  if (!parsed.success || parsed.data.pair !== pair) throw new BadGatewayError('Cloud account pairing does not match');
  return parsed.data.accountId;
}

export async function cloudHandoff(payload: { action: 'start'; callback: string; state: string; challenge: string }
  | { action: 'redeem'; code: string; verifier: string }
  | { action: 'share-start'; callback: string }
  | { action: 'share-approve'; requestId: string; relay: string; accountId: string; verifierVersion: number }) {
  if (!binding()) await syncCloudIdentity();
  const pair = binding()?.pair;
  if (!pair) throw new BadGatewayError('Cloud accounts have not synced to this LAN');
  const result = z.object({ pair: z.string().uuid() }).passthrough().safeParse(await cloudRequest('handoff', { ...payload, pair }));
  if (!result.success || result.data.pair !== pair) throw new BadGatewayError('Cloud account pairing does not match');
  return result.data;
}
