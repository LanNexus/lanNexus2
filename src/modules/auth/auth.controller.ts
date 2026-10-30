import type { Request, Response } from 'express';
import { db } from '../../db/client';
import { users } from '../../db/schema';
import { eq } from 'drizzle-orm';
import { ConflictError, UnauthorizedError } from '../../shared/errors';
import { hashPassword, verifyPassword } from '../../auth/crypto';
import { createSession, createSessionCookie, clearSessionCookie, invalidateSession } from '../../auth/session';
import { UserResource } from './auth.resource';
import type { RegisterInput, LoginInput } from './auth.validation';

export async function register(req: Request, res: Response) {
  const input = req.body as RegisterInput;

  const existing = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
  if (existing.length > 0) {
    throw new ConflictError('Email already registered');
  }

  const passwordHash = await hashPassword(input.password);
  const [result] = await db.insert(users).values({
    email: input.email,
    passwordHash,
    displayName: input.displayName ?? null,
  });

  const userId = result.insertId;
  const { token } = await createSession(userId);

  res.setHeader('Set-Cookie', createSessionCookie(token));
  return UserResource.make({
    id: userId,
    email: input.email,
    displayName: input.displayName ?? null,
    role: 'user',
  });
}

export async function login(req: Request, res: Response) {
  const input = req.body as LoginInput;

  const [user] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
  if (!user) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const { token } = await createSession(user.id);

  res.setHeader('Set-Cookie', createSessionCookie(token));
  return UserResource.make(user);
}

export async function logout(req: Request, res: Response) {
  if (req.sessionId) {
    await invalidateSession(req.sessionId);
  }
  res.setHeader('Set-Cookie', clearSessionCookie());
  res.status(204);
}

export async function me(req: Request) {
  return UserResource.make(req.user!);
}
