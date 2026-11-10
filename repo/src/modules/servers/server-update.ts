import type { Database } from 'bun:sqlite';
import type { ServerRow } from '@/db/schema';
import type { ServerManifest } from '@/ingest/server-manifest';
import { isValidId } from '@/ingest/paths';
import { parseServerManifest } from '@/ingest/server-manifest';
import { getServerById, updateServer } from '@/db/servers.repository';
import { InternalError, NotFoundError, ValidationError } from '@/shared/errors';
import { logger } from '@/shared/logger';
import { nameSchema } from './servers.validation';

export interface UpdateServerResult {
  row: ServerRow;
  manifest: ServerManifest;
}

/**
 * Apply a manual rename to a server.
 *
 * The edit is written to both the column (list/search) and the stored manifest
 * (detail/manifest endpoints) so every read path stays consistent. Ingest-
 * derived fields are left untouched.
 */
export async function updateServerName(
  deps: { db: Database },
  id: string,
  rawName: string,
): Promise<UpdateServerResult> {
  if (!isValidId(id)) throw new NotFoundError('Server not found');

  const { db } = deps;
  const row = getServerById(db, id);
  if (!row) throw new NotFoundError('Server not found');

  const parsed = nameSchema.safeParse(rawName);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? 'Invalid name';
    throw new ValidationError(message, parsed.error.flatten());
  }
  const name = parsed.data;

  const manifest = parseServerManifest(row.manifest);
  const now = new Date().toISOString();
  const nextManifest: ServerManifest = { ...manifest, name, updatedAt: now };

  let updated: boolean;
  try {
    updated = updateServer(db, id, {
      name,
      manifest: JSON.stringify(nextManifest),
      updatedAt: now,
    });
  } catch (err) {
    logger.error('Failed to persist server update', {
      id,
      message: err instanceof Error ? err.message : String(err),
    });
    throw new InternalError();
  }

  if (!updated) {
    // The row disappeared between read and write (e.g. concurrent delete).
    throw new NotFoundError('Server not found');
  }

  const updatedRow = getServerById(db, id);
  if (!updatedRow) throw new NotFoundError('Server not found');

  return { row: updatedRow, manifest: nextManifest };
}
