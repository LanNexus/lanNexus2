import type { Request, Response } from 'express';
import { db } from '../../db/client';
import { users } from '../../db/schema';
import { eq, and, or, sql, ne } from 'drizzle-orm';
import { like } from '../../shared/utils/like';
import { ForbiddenError, NotFoundError, ConflictError } from '../../shared/errors';
import { isUniqueConstraintError } from '../../db/errors';
import { parsePagination, buildMeta } from '../../shared/utils/pagination';
import { hashPassword } from '../../auth/crypto';
import { AdminUserResource } from './admin.resource';
import type { ListUsersInput, CreateUserInput, UpdateUserInput } from './admin.validation';

export async function listUsers(req: Request) {
  const input = req.query as ListUsersInput;
  const { page, perPage, offset } = parsePagination(input);

  const conditions = [];
  if (input.search) {
    conditions.push(or(like(users.email, input.search), like(users.displayName, input.search)));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [countRow] = await db
    .select({ total: sql<number>`count(*)` })
    .from(users)
    .where(whereClause);

  const total = countRow?.total ?? 0;

  const rows = await db
    .select()
    .from(users)
    .where(whereClause)
    .orderBy(users.id)
    .limit(perPage)
    .offset(offset);

  return {
    items: AdminUserResource.collection(rows),
    meta: buildMeta(total, page, perPage),
  };
}

export async function createUser(req: Request) {
  const input = req.body as CreateUserInput;

  const existing = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
  if (existing.length > 0) {
    throw new ConflictError('Email already registered');
  }

  const passwordHash = await hashPassword(input.password);
  try {
    const [newUser] = await db.insert(users).values({
      email: input.email,
      passwordHash,
      displayName: input.displayName ?? null,
      role: input.role,
      avatarOptions: input.avatarOptions ?? null,
    }).returning();

    return AdminUserResource.make(newUser!);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new ConflictError('Email already registered');
    }
    throw err;
  }
}

export async function getUser(req: Request) {
  const targetId = parseInt(req.params.id as string, 10);

  const [user] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
  if (!user) {
    throw new NotFoundError('User not found');
  }

  return AdminUserResource.make(user);
}

export async function updateUser(req: Request) {
  const input = req.body as UpdateUserInput;
  const targetId = parseInt(req.params.id as string, 10);
  const currentUserId = req.user!.id;

  if (targetId === currentUserId && input.role !== 'admin') {
    throw new ForbiddenError('You cannot demote yourself');
  }

  const [existing] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
  if (!existing) {
    throw new NotFoundError('User not found');
  }

  if (existing.email === null && input.role !== undefined && input.role !== 'user') {
    throw new ForbiddenError('Basic players must link a verified Discord account before becoming staff');
  }

  // Check email uniqueness if changing email
  if (input.email && input.email !== existing.email) {
    const duplicate = await db
      .select()
      .from(users)
      .where(and(eq(users.email, input.email), ne(users.id, targetId)))
      .limit(1);
    if (duplicate.length > 0) {
      throw new ConflictError('Email already registered');
    }
  }

  const updates: Record<string, unknown> = {};
  if (input.email !== undefined) updates.email = input.email;
  if (input.displayName !== undefined) updates.displayName = input.displayName;
  if (input.role !== undefined) updates.role = input.role;
  if (input.avatarOptions !== undefined) updates.avatarOptions = input.avatarOptions;

  await db.update(users).set(updates).where(eq(users.id, targetId));

  const [updated] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
  return AdminUserResource.make(updated!);
}

export async function deleteUser(req: Request, res: Response) {
  const targetId = parseInt(req.params.id as string, 10);
  const currentUserId = req.user!.id;

  if (targetId === currentUserId) {
    throw new ForbiddenError('You cannot delete your own account');
  }

  const [existing] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
  if (!existing) {
    throw new NotFoundError('User not found');
  }

  await db.delete(users).where(eq(users.id, targetId));

  res.status(204);
}
