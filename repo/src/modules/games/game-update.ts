import type { Database } from 'bun:sqlite';
import type { GameRow } from '@/db/schema';
import type { Manifest } from '@/ingest/manifest';
import { isValidId } from '@/ingest/paths';
import { parseManifest } from '@/ingest/manifest';
import { getGameById, updateGame } from '@/db/games.repository';
import { InternalError, NotFoundError, ValidationError } from '@/shared/errors';
import { logger } from '@/shared/logger';
import { nameSchema } from './games.validation';

export interface UpdateGameResult {
  row: GameRow;
  manifest: Manifest;
}

/**
 * Apply a manual rename to a game.
 *
 * The edit is written to both the column (list/search) and the stored manifest
 * (detail/manifest endpoints) so every read path stays consistent. The manifest
 * icon and all ingest-derived fields are left untouched.
 */
export async function updateGameName(
  deps: { db: Database },
  id: string,
  rawName: string,
): Promise<UpdateGameResult> {
  if (!isValidId(id)) throw new NotFoundError('Game not found');

  const { db } = deps;
  const row = getGameById(db, id);
  if (!row) throw new NotFoundError('Game not found');

  const parsed = nameSchema.safeParse(rawName);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? 'Invalid name';
    throw new ValidationError(message, parsed.error.flatten());
  }
  const name = parsed.data;

  const manifest = parseManifest(row.manifest);
  const now = new Date().toISOString();
  const nextManifest: Manifest = { ...manifest, name, updatedAt: now };

  let updated: boolean;
  try {
    updated = updateGame(db, id, {
      name,
      manifest: JSON.stringify(nextManifest),
      updatedAt: now,
    });
  } catch (err) {
    logger.error('Failed to persist game update', {
      id,
      message: err instanceof Error ? err.message : String(err),
    });
    throw new InternalError();
  }

  if (!updated) {
    // The row disappeared between read and write (e.g. concurrent delete).
    throw new NotFoundError('Game not found');
  }

  const updatedRow = getGameById(db, id);
  if (!updatedRow) throw new NotFoundError('Game not found');

  return { row: updatedRow, manifest: nextManifest };
}
