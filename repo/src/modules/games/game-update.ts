import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import type { GameRow } from '@/db/schema';
import type { Manifest } from '@/ingest/manifest';
import { isValidId } from '@/ingest/paths';
import { parseManifest } from '@/ingest/manifest';
import { getGameById, updateGame } from '@/db/games.repository';
import { InternalError, NotFoundError, ValidationError } from '@/shared/errors';
import { logger } from '@/shared/logger';
import {
  cleanupIcon,
  parseIconFile,
  removeIcon,
  writeIcon,
} from '@/shared/image-upload';
import { nameSchema } from './games.validation';

export interface UpdateGameNameIconInput {
  name?: string;
  icon?: Blob;
}

export interface UpdateGameResult {
  row: GameRow;
  manifest: Manifest;
}

/**
 * Apply a manual edit to a game's name and/or icon.
 *
 * Name edits are written to both the column (list/search) and the stored
 * manifest (detail/manifest endpoints) so every read path stays consistent.
 * Icon uploads are sniffed, given a server-generated filename, stored under
 * images/<id>/, and referenced as `images/<filename>` in both places.
 *
 * The previous icon is removed only when no image field still references it.
 */
export async function updateGameNameAndIcon(
  deps: { config: AppConfig; db: Database },
  id: string,
  input: UpdateGameNameIconInput,
): Promise<UpdateGameResult> {
  if (!isValidId(id)) throw new NotFoundError('Game not found');

  const { config, db } = deps;
  const row = getGameById(db, id);
  if (!row) throw new NotFoundError('Game not found');

  const rawName = input.name;
  const iconBlob = input.icon;
  const hasName = typeof rawName === 'string';
  const hasIcon = iconBlob !== undefined && iconBlob.size > 0;

  if (!hasName && !hasIcon) {
    throw new ValidationError('Nothing to update');
  }

  const manifest = parseManifest(row.manifest);
  let name = manifest.name;

  if (typeof rawName === 'string') {
    const parsed = nameSchema.safeParse(rawName);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? 'Invalid name';
      throw new ValidationError(message, parsed.error.flatten());
    }
    name = parsed.data;
  }

  let iconValue = manifest.icon ?? null;
  let staged = false;

  if (iconBlob !== undefined && iconBlob.size > 0) {
    const icon = await parseIconFile(iconBlob);
    iconValue = await writeIcon(config.REPO_IMAGES_DIR, id, icon);
    staged = true;
  }

  const now = new Date().toISOString();
  const nextManifest: Manifest = { ...manifest, name, icon: iconValue, updatedAt: now };

  let updated: boolean;
  try {
    updated = updateGame(db, id, {
      name,
      icon: iconValue,
      manifest: JSON.stringify(nextManifest),
      updatedAt: now,
    });
  } catch (err) {
    logger.error('Failed to persist game update', {
      id,
      message: err instanceof Error ? err.message : String(err),
    });
    // Roll back the freshly written icon so a failed update leaves no orphan.
    if (staged) {
      await removeIcon(config.REPO_IMAGES_DIR, id, iconValue).catch(() => undefined);
    }
    throw new InternalError();
  }

  if (!updated) {
    // The row disappeared between read and write (e.g. concurrent delete).
    if (staged) {
      await removeIcon(config.REPO_IMAGES_DIR, id, iconValue).catch(() => undefined);
    }
    throw new NotFoundError('Game not found');
  }

  // Best-effort cleanup of the previous icon once nothing references it.
  if (manifest.icon && manifest.icon !== iconValue) {
    await cleanupIcon(config.REPO_IMAGES_DIR, id, manifest.icon, nextManifest).catch(
      () => undefined,
    );
  }

  const updatedRow = getGameById(db, id);
  if (!updatedRow) throw new NotFoundError('Game not found');

  return { row: updatedRow, manifest: nextManifest };
}
