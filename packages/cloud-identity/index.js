import { z } from 'zod';

export const MAX_ENROLLED = 1000;
export const MAX_SYNC_EDITS = 100;
export const MAX_SYNC_DELETIONS = 100;
export const identityPasswordOptions = { algorithm: 'argon2id', memoryCost: 19456, timeCost: 2 };
export const identitySecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const usernameSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_.-]{2,31}$/);
export const displayNameSchema = z.string().trim().min(1).max(100);
export const passwordSchema = z.string().min(8).max(128);
export const emailSchema = z.string().trim().max(255).pipe(z.union([z.literal(''), z.string().email()]));
export const themeSchema = z.enum(['light', 'dark', 'system']);
export const avatarSchema = z.string().refine(value => {
  if (!value) return true;
  if (new TextEncoder().encode(value).length > 4096) return false;
  try {
    const parsed = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}, 'Invalid avatar options');
export const credentialsSchema = z.object({ username: usernameSchema, password: z.string().min(1).max(128) });
const profileFields = {
  username: usernameSchema,
  displayName: displayNameSchema,
  email: emailSchema,
  avatar: avatarSchema,
  themeMode: themeSchema,
};
export const profileSchema = z.object({
  ...profileFields,
}).partial().strict().refine(input => Object.keys(input).length > 0);

const version = z.number().int().nonnegative().safe();
// Only accept verifiers with our fixed work factor, salt length and output size.
const verifier = z.string().regex(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{43}\$[A-Za-z0-9+/]{43}$/);
const accountId = z.string().uuid();

const replicaAccountSchema = z.object({
  id: accountId,
  username: usernameSchema,
  displayName: displayNameSchema,
  verifier,
  usernameVersion: version,
  displayNameVersion: version,
  verifierVersion: version,
  email: emailSchema.default(''),
  emailVersion: version.default(0),
  avatar: avatarSchema.default(''),
  avatarVersion: version.default(0),
  themeMode: themeSchema.default('system'),
  themeModeVersion: version.default(0),
}).strict();

export const identityFields = ['username', 'displayName', 'verifier', 'email', 'avatar', 'themeMode'];

const editBase = z.object({ id: accountId, version });
const edit = z.discriminatedUnion('field', [
  editBase.extend({ field: z.literal('username'), value: usernameSchema }),
  editBase.extend({ field: z.literal('displayName'), value: displayNameSchema }),
  editBase.extend({ field: z.literal('verifier'), value: verifier }),
  editBase.extend({ field: z.literal('email'), value: emailSchema }),
  editBase.extend({ field: z.literal('avatar'), value: avatarSchema }),
  editBase.extend({ field: z.literal('themeMode'), value: themeSchema }),
]);

export const syncRequest = z.object({
  pair: accountId.optional(),
  edits: z.array(edit).max(MAX_SYNC_EDITS),
  deletions: z.array(accountId).min(1).max(MAX_SYNC_DELETIONS).optional(),
}).strict().refine(input => input.pair !== undefined || (input.edits.length === 0 && !input.deletions));

export const syncResponse = z.object({
  pair: accountId,
  accounts: z.array(replicaAccountSchema).max(MAX_ENROLLED),
  accepted: z.array(z.boolean()).max(MAX_SYNC_EDITS),
}).strict().refine(({ accounts }) =>
  new Set(accounts.map(account => account.id)).size === accounts.length &&
  new Set(accounts.map(account => account.username)).size === accounts.length,
);
