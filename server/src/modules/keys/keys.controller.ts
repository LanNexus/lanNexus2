import type { Request } from 'express';
import { db } from '../../db/client';
import { games, gameKeys, users } from '../../db/schema';
import { eq, and, sql } from 'drizzle-orm';
import { NotFoundError, ConflictError, ForbiddenError } from '../../shared/errors';
import { KeyResource } from './keys.resource';
import { broadcast } from '../../ws';
import type { AddKeyInput, AssignKeyInput } from './keys.validation';
import { assertGameVisible } from '@/modules/games/games.access';

/** List keys for a game. Returns different shapes based on role. */
export async function listKeys(req: Request) {
  const gameId = req.params.gameId as string;
  const user = req.user!;

  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  assertGameVisible(req, game);

  if (user.role === 'admin') {
    // Admin: return all keys with claimer name
    const rows = await db
      .select({
        id: gameKeys.id,
        key: gameKeys.key,
        claimedBy: gameKeys.claimedBy,
        claimedAt: gameKeys.claimedAt,
        createdAt: gameKeys.createdAt,
        claimedByName: users.displayName,
      })
      .from(gameKeys)
      .leftJoin(users, eq(gameKeys.claimedBy, users.id))
      .where(eq(gameKeys.gameId, gameId))
      .orderBy(gameKeys.createdAt);

    return { keys: KeyResource.collection(rows) };
  }

  // Regular user: return their claimed key + available count
  const [claimedRow] = await db
    .select()
    .from(gameKeys)
    .where(and(eq(gameKeys.gameId, gameId), eq(gameKeys.claimedBy, user.id)))
    .limit(1);

  const availableRows = await db
    .select({ count: sql<number>`count(*)` })
    .from(gameKeys)
    .where(and(eq(gameKeys.gameId, gameId), sql`${gameKeys.claimedBy} IS NULL`));
  const availableRow = availableRows[0];

  return {
    claimedKey: claimedRow
      ? { id: claimedRow.id, key: claimedRow.key, claimedAt: claimedRow.claimedAt }
      : null,
    availableCount: Number(availableRow?.count ?? 0),
  };
}

/** Add a key to a game (admin only). */
export async function addKey(req: Request) {
  const gameId = req.params.gameId as string;
  const input = req.body as AddKeyInput;

  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  if (!game) throw new NotFoundError('Game not found');

  // Check for duplicate key within this game
  const [existing] = await db
    .select()
    .from(gameKeys)
    .where(and(eq(gameKeys.gameId, gameId), eq(gameKeys.key, input.key)))
    .limit(1);
  if (existing) throw new ConflictError('This key already exists for this game');

  const [newKey] = await db.insert(gameKeys).values({
    gameId,
    key: input.key,
  }).returning();

  const resource = KeyResource.make({ ...newKey!, claimedByName: null });
  broadcast({ type: 'key:added', payload: { gameId, key: resource as never } });
  return resource;
}

/** Claim an available key for the current user. */
export async function claimKey(req: Request) {
  const gameId = req.params.gameId as string;
  const user = req.user!;

  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  assertGameVisible(req, game);

  // Check if user already has a key for this game
  const [alreadyClaimed] = await db
    .select()
    .from(gameKeys)
    .where(and(eq(gameKeys.gameId, gameId), eq(gameKeys.claimedBy, user.id)))
    .limit(1);
  if (alreadyClaimed) throw new ForbiddenError('You have already claimed a key for this game');

  // Find the oldest available key
  const [availableKey] = await db
    .select()
    .from(gameKeys)
    .where(and(eq(gameKeys.gameId, gameId), sql`${gameKeys.claimedBy} IS NULL`))
    .orderBy(gameKeys.createdAt)
    .limit(1);

  if (!availableKey) throw new ConflictError('No keys available');

  // Atomically claim — condition prevents race double-claim
  await db.update(gameKeys)
    .set({ claimedBy: user.id, claimedAt: new Date() })
    .where(and(eq(gameKeys.id, availableKey.id), sql`${gameKeys.claimedBy} IS NULL`));

  broadcast({ type: 'key:claimed', payload: { gameId, keyId: availableKey.id, userId: user.id } });

  return { id: availableKey.id, key: availableKey.key, claimedAt: new Date() };
}

/** Assign an available key to a specific user (admin only). */
export async function assignKey(req: Request) {
  const keyId = Number(req.params.keyId);
  const input = req.body as AssignKeyInput;

  const [existing] = await db.select().from(gameKeys).where(eq(gameKeys.id, keyId)).limit(1);
  if (!existing) throw new NotFoundError('Key not found');
  if (existing.claimedBy) throw new ConflictError('Key is already claimed');

  const [targetUser] = await db.select().from(users).where(eq(users.id, input.userId)).limit(1);
  if (!targetUser) throw new NotFoundError('User not found');

  // Check if user already has a key for this game
  const [alreadyClaimed] = await db
    .select()
    .from(gameKeys)
    .where(and(eq(gameKeys.gameId, existing.gameId), eq(gameKeys.claimedBy, input.userId)))
    .limit(1);
  if (alreadyClaimed) throw new ConflictError('User already has a key for this game');

  await db.update(gameKeys)
    .set({ claimedBy: input.userId, claimedAt: new Date() })
    .where(eq(gameKeys.id, keyId));

  const [updated] = await db
    .select({
      id: gameKeys.id,
      key: gameKeys.key,
      claimedBy: gameKeys.claimedBy,
      claimedAt: gameKeys.claimedAt,
      createdAt: gameKeys.createdAt,
      claimedByName: users.displayName,
    })
    .from(gameKeys)
    .leftJoin(users, eq(gameKeys.claimedBy, users.id))
    .where(eq(gameKeys.id, keyId))
    .limit(1);

  if (!updated) throw new NotFoundError('Key not found after update');
  broadcast({ type: 'key:assigned', payload: { gameId: existing.gameId, key: KeyResource.make(updated) as never } });
  return KeyResource.make(updated);
}

/** Unassign a key, returning it to the available pool (admin only). */
export async function unassignKey(req: Request) {
  const keyId = Number(req.params.keyId);

  const [existing] = await db.select().from(gameKeys).where(eq(gameKeys.id, keyId)).limit(1);
  if (!existing) throw new NotFoundError('Key not found');

  await db.update(gameKeys)
    .set({ claimedBy: null, claimedAt: null })
    .where(eq(gameKeys.id, keyId));

  const [updated] = await db
    .select({
      id: gameKeys.id,
      key: gameKeys.key,
      claimedBy: gameKeys.claimedBy,
      claimedAt: gameKeys.claimedAt,
      createdAt: gameKeys.createdAt,
      claimedByName: users.displayName,
    })
    .from(gameKeys)
    .leftJoin(users, eq(gameKeys.claimedBy, users.id))
    .where(eq(gameKeys.id, keyId))
    .limit(1);

  if (!updated) throw new NotFoundError('Key not found after update');
  broadcast({ type: 'key:unassigned', payload: { gameId: existing.gameId, keyId: Number(req.params.keyId) } });
  return KeyResource.make(updated);
}

/** Delete a key (admin only). */
export async function deleteKey(req: Request) {
  const keyId = Number(req.params.keyId);

  const [existing] = await db.select().from(gameKeys).where(eq(gameKeys.id, keyId)).limit(1);
  if (!existing) throw new NotFoundError('Key not found');

  const gameId = existing.gameId;
  await db.delete(gameKeys).where(eq(gameKeys.id, keyId));
  broadcast({ type: 'key:deleted', payload: { gameId, keyId } });
}
