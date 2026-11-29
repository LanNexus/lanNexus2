import type { Request, Response } from 'express';
import { db } from '../../db/client';
import { users } from '../../db/schema';
import { initialUserRole } from '../../db/initial-user-role';
import { eq, ne, and } from 'drizzle-orm';
import { ConflictError, UnauthorizedError, BadRequestError, ForbiddenError } from '../../shared/errors';
import { isUniqueConstraintError } from '../../db/errors';
import { hashPassword, verifyPassword } from '../../auth/crypto';
import { createSession, createSessionSync, createSessionCookie, clearSessionCookie, invalidateSession } from '../../auth/session';
import { serializeAuthUser } from './auth.resource';
import type { RegisterInput, LoginInput, UpdateProfileInput, UpdatePasswordInput } from './auth.validation';
import { identityForUser, queueIdentityEdits, requireLocalRegistration } from '@/modules/cloud/cloud-identity.service';
import { updateCloudPassword } from '@/modules/cloud/cloud-identity.controller';
import { profileSchema } from '@lannexus/cloud-identity';

export async function register(req: Request, res: Response) {
  requireLocalRegistration();
  const input = req.body as RegisterInput;

  const existing = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
  if (existing.length > 0) {
    throw new ConflictError('Email already registered');
  }

  const passwordHash = await hashPassword(input.password);
  let userId: number;
  let userRole: string;
  try {
    const [newUser] = await db.insert(users).values({
      email: input.email,
      passwordHash,
      displayName: input.displayName ?? null,
      avatarOptions: input.avatarOptions ?? null,
      role: initialUserRole(),
    }).returning({ id: users.id, role: users.role });
    userId = newUser!.id;
    userRole = newUser!.role;
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new ConflictError('Email already registered');
    }
    throw err;
  }

  const { token } = await createSession(userId);

  res.setHeader('Set-Cookie', createSessionCookie(token));
  return serializeAuthUser({
    id: userId,
    email: input.email,
    displayName: input.displayName ?? null,
    role: userRole,
    avatarOptions: input.avatarOptions ?? null,
  });
}

export async function login(req: Request, res: Response) {
  const input = req.body as LoginInput;

  const [user] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
  if (!user) {
    throw new UnauthorizedError('Invalid email or password');
  }

  if (identityForUser(user.id)) throw new UnauthorizedError('Use your Cloud username to sign in to this account');
  if (!user.passwordHash) {
    throw new UnauthorizedError('This account uses Discord login — please log in with Discord');
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const { token } = db.transaction(tx => {
    const latest = tx.select({ hash: users.passwordHash }).from(users).where(eq(users.id, user.id)).get();
    if (latest?.hash !== user.passwordHash || identityForUser(user.id)) throw new UnauthorizedError('Invalid email or password');
    return createSessionSync(user.id);
  }, { behavior: 'immediate' });

  res.setHeader('Set-Cookie', createSessionCookie(token));
  return serializeAuthUser(user);
}

export async function logout(req: Request, res: Response) {
  if (req.sessionId) {
    await invalidateSession(req.sessionId);
  }
  res.setHeader('Set-Cookie', clearSessionCookie());
  res.status(204);
}

export async function me(req: Request) {
  return serializeAuthUser(req.user!);
}

export async function updateProfile(req: Request) {
  const input = req.body as UpdateProfileInput;
  if (req.sessionKind === 'desktop-basic' && input.email !== undefined) {
    throw new ForbiddenError('Basic players cannot claim an email; sign in with Discord to link an account');
  }
  const userId = req.user!.id;
  if (identityForUser(userId)) {
    if (!req.is('application/json')) throw new BadRequestError('Expected application/json');
    const shared = profileSchema.safeParse({
      ...(input.email !== undefined ? { email: input.email } : {}),
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(input.avatarOptions !== undefined ? { avatar: input.avatarOptions === null ? '' : JSON.stringify(input.avatarOptions) } : {}),
      ...(input.themeMode !== undefined ? { themeMode: input.themeMode } : {}),
    });
    if (!shared.success) throw new BadRequestError('Invalid shared Cloud profile');
    queueIdentityEdits(userId, shared.data, req.sessionId!);
    const user = db.select().from(users).where(eq(users.id, userId)).get();
    if (!user) throw new BadRequestError('User not found');
    return serializeAuthUser(user);
  }

  // Check email uniqueness if changing email
  if (input.email && input.email !== req.user!.email) {
    const existing = await db
      .select()
      .from(users)
      .where(and(eq(users.email, input.email), ne(users.id, userId)))
      .limit(1);
    if (existing.length > 0) {
      throw new ConflictError('Email already registered');
    }
  }

  const updates: Record<string, unknown> = {};
  if (input.email !== undefined) updates.email = input.email;
  if (input.displayName !== undefined) updates.displayName = input.displayName;
  if (input.avatarOptions !== undefined) updates.avatarOptions = input.avatarOptions;
  if (input.themeMode !== undefined) updates.themeMode = input.themeMode;

  db.transaction(tx => {
    if (identityForUser(userId)) throw new ConflictError('Account was linked while saving; try again');
    tx.update(users).set(updates).where(eq(users.id, userId)).run();
  }, { behavior: 'immediate' });

  // Fetch updated user to return
  const [updated] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!updated) {
    throw new BadRequestError('User not found');
  }

  return serializeAuthUser(updated);
}

export async function updatePassword(req: Request, res: Response) {
  if (req.sessionKind === 'desktop-basic') {
    throw new ForbiddenError('Basic players must verify an account before setting a password');
  }
  const input = req.body as UpdatePasswordInput;
  const userId = req.user!.id;
  if (identityForUser(userId)) {
    if (!req.is('application/json')) throw new BadRequestError('Expected application/json');
    res.setHeader('Cache-Control', 'no-store');
    return updateCloudPassword(req, res, input.currentPassword, input.newPassword);
  }

  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) {
    throw new BadRequestError('User not found');
  }

  // OAuth-only users can set a password for the first time (no current password required)
  if (user.passwordHash) {
    const valid = Boolean(input.currentPassword) && await verifyPassword(input.currentPassword, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedError('Current password is incorrect');
    }
  }

  const newHash = await hashPassword(input.newPassword);
  db.transaction(tx => {
    const latest = tx.select({ hash: users.passwordHash }).from(users).where(eq(users.id, userId)).get();
    if (!latest || latest.hash !== user.passwordHash || identityForUser(userId)) throw new ConflictError('Password changed while saving');
    tx.update(users).set({ passwordHash: newHash }).where(eq(users.id, userId)).run();
  }, { behavior: 'immediate' });

  res.status(204);
}
