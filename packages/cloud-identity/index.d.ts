import type { z } from 'zod';

export const MAX_ENROLLED: number;
export const MAX_SYNC_EDITS: number;
export const MAX_SYNC_DELETIONS: number;
export const identityPasswordOptions: { algorithm: 'argon2id'; memoryCost: number; timeCost: number };
export const identitySecret: z.ZodString;
export const usernameSchema: z.ZodString;
export const displayNameSchema: z.ZodString;
export const passwordSchema: z.ZodString;
export const emailSchema: z.ZodType<string>;
export const avatarSchema: z.ZodType<string>;
export const themeSchema: z.ZodType<'light' | 'dark' | 'system'>;
export const credentialsSchema: z.ZodObject<{ username: z.ZodString; password: z.ZodString }>;
export const profileSchema: z.ZodType<Partial<Pick<ReplicaAccount, 'username' | 'displayName' | 'email' | 'avatar' | 'themeMode'>>>;

export type ReplicaAccount = {
  id: string;
  username: string;
  displayName: string;
  verifier: string;
  usernameVersion: number;
  displayNameVersion: number;
  verifierVersion: number;
  email: string;
  emailVersion: number;
  avatar: string;
  avatarVersion: number;
  themeMode: 'light' | 'dark' | 'system';
  themeModeVersion: number;
};

export const identityFields: readonly ['username', 'displayName', 'verifier', 'email', 'avatar', 'themeMode'];
export type IdentityField = typeof identityFields[number];
export type IdentityEdit = { id: string; version: number; field: IdentityField; value: string };

export const syncRequest: z.ZodType<{ pair?: string; edits: IdentityEdit[]; deletions?: string[] }>;
export const syncResponse: z.ZodType<{ pair: string; accounts: ReplicaAccount[]; accepted: boolean[] }>;
