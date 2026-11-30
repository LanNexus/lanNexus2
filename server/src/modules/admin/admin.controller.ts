import type { Request, Response } from 'express';
import { db } from '../../db/client';
import { cloudIdentities, sessions, users } from '../../db/schema';
import { eq, and, or, sql, ne } from 'drizzle-orm';
import { like } from '../../shared/utils/like';
import { ForbiddenError, NotFoundError, ConflictError } from '../../shared/errors';
import { isUniqueConstraintError } from '../../db/errors';
import { parsePagination, buildMeta } from '../../shared/utils/pagination';
import { hashPassword } from '../../auth/crypto';
import { AdminUserResource } from './admin.resource';
import type { ListUsersInput, CreateUserInput, UpdateUserInput } from './admin.validation';
import { identityForUser, requireLocalRegistration, syncCloudIdentity } from '@/modules/cloud/cloud-identity.service';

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
    .select({ user: users, cloudId: cloudIdentities.id })
    .from(users)
    .leftJoin(cloudIdentities, eq(cloudIdentities.userId, users.id))
    .where(whereClause)
    .orderBy(users.id)
    .limit(perPage)
    .offset(offset);

  return {
    items: AdminUserResource.collection(rows.map(({ user, cloudId }) => ({ ...user, cloudLinked: cloudId !== null }))),
    meta: buildMeta(total, page, perPage),
  };
}

export async function createUser(req: Request) {
  requireLocalRegistration();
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

  return AdminUserResource.make({ ...user, cloudLinked: Boolean(identityForUser(targetId)) });
}

export async function updateUser(req: Request) {
  const input = req.body as UpdateUserInput;
  const targetId = parseInt(req.params.id as string, 10);
  const currentUserId = req.user!.id;

  if (targetId === currentUserId && input.role !== 'admin') {
    throw new ForbiddenError('You cannot demote yourself');
  }

  return db.transaction(tx => {
    const existing = tx.select().from(users).where(eq(users.id, targetId)).get();
    if (!existing) throw new NotFoundError('User not found');

    const identity = identityForUser(targetId);
    if (existing.email === null && !identity?.account && input.role !== undefined && input.role !== 'user') {
      throw new ForbiddenError('Basic players must link a verified account before becoming staff');
    }
    if (identity && ((input.displayName !== undefined && input.displayName !== existing.displayName) ||
      (input.email !== undefined && input.email !== existing.email) || input.avatarOptions !== undefined)) {
      throw new ConflictError('The user manages these settings through their shared Cloud profile');
    }

    if (input.email && input.email !== existing.email) {
      const duplicate = tx.select().from(users).where(and(eq(users.email, input.email), ne(users.id, targetId))).get();
      if (duplicate) throw new ConflictError('Email already registered');
    }

    const updated = tx.update(users).set(input).where(eq(users.id, targetId)).returning().get()!;
    return AdminUserResource.make({ ...updated, cloudLinked: Boolean(identity) });
  }, { behavior: 'immediate' });
}

export async function deleteUser(req: Request, res: Response) {
  const targetId = parseInt(req.params.id as string, 10);
  const currentUserId = req.user!.id;

  if (targetId === currentUserId) {
    throw new ForbiddenError('You cannot delete your own account');
  }

  const linked = db.transaction(tx => {
    if (!tx.select({ id: users.id }).from(users).where(eq(users.id, targetId)).get()) {
      throw new NotFoundError('User not found');
    }
    const identity = tx.select({ id: cloudIdentities.id }).from(cloudIdentities).where(eq(cloudIdentities.userId, targetId)).get();
    if (identity) {
      if (req.sessionKind !== 'web') throw new ForbiddenError('A web administrator session is required to delete a Cloud-linked account');
      tx.update(cloudIdentities).set({
        pendingDeletion: true, account: null, username: null, pending: null, conflicts: null,
      }).where(eq(cloudIdentities.id, identity.id)).run();
    }
    tx.delete(sessions).where(eq(sessions.userId, targetId)).run();
    tx.delete(users).where(eq(users.id, targetId)).run();
    return Boolean(identity);
  }, { behavior: 'immediate' });
  if (linked) void syncCloudIdentity().catch(() => undefined);

  res.status(204);
}
