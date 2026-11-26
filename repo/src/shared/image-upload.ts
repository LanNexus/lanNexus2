import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { realpath, rename, rm, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Manifest } from '@/ingest/manifest';
import { isValidId } from '@/ingest/paths';
import { ValidationError } from '@/shared/errors';
import { logger } from '@/shared/logger';
import { isSafeImageName, mimeTypeFor, sniffImageExtension } from '@/shared/images';

/** Maximum accepted icon size (5 MB). */
export const MAX_ICON_BYTES = 5 * 1024 * 1024;

export interface ParsedIcon {
  filename: string;
  extension: string;
  mimeType: string;
  bytes: Uint8Array;
}

/**
 * Validate an uploaded icon by size and magic bytes, then assign a
 * server-generated filename. The client-provided filename and MIME type are
 * deliberately ignored so they cannot influence storage or later serving.
 */
export async function parseIconFile(file: Blob): Promise<ParsedIcon> {
  const bytes = new Uint8Array(await file.arrayBuffer());

  if (bytes.byteLength === 0) {
    throw new ValidationError('Icon file is empty');
  }
  if (bytes.byteLength > MAX_ICON_BYTES) {
    throw new ValidationError('Icon must be 5 MB or less');
  }

  const extension = sniffImageExtension(bytes);
  if (!extension) {
    throw new ValidationError('Icon must be a PNG, JPG, WebP or GIF image');
  }

  const filename = `icon-${randomUUID()}${extension}`;
  if (!isSafeImageName(filename)) {
    // Unreachable for the generated format; kept as defense in depth.
    throw new ValidationError('Invalid icon file');
  }

  return { filename, extension, mimeType: mimeTypeFor(filename), bytes };
}

/**
 * Write an icon into images/<id>/ under its final name via a staged temp file,
 * then return the manifest-relative path (`images/<filename>`).
 */
export async function writeIcon(
  imagesDir: string,
  id: string,
  icon: ParsedIcon,
): Promise<string> {
  if (!isValidId(id)) throw new ValidationError('Invalid game id');

  const dir = path.join(imagesDir, id);
  mkdirSync(dir, { recursive: true });

  const stagePath = path.join(dir, `.stage-${randomUUID()}${icon.extension}`);
  const finalPath = path.join(dir, icon.filename);

  try {
    await Bun.write(stagePath, icon.bytes);
    await rename(stagePath, finalPath);
  } catch (err) {
    await unlink(stagePath).catch(() => undefined);
    throw err;
  }

  return `images/${icon.filename}`;
}

/**
 * Remove a server-stored icon referenced as `images/<file>` from the game's
 * image directory. Returns false when the value is not a safe relative path or
 * the resolved target escapes the game directory.
 */
export async function removeIcon(
  imagesDir: string,
  id: string,
  oldValue: unknown,
): Promise<boolean> {
  if (!isValidId(id)) return false;
  if (typeof oldValue !== 'string' || !oldValue.startsWith('images/')) return false;
  const base = oldValue.slice('images/'.length);
  if (!isSafeImageName(base)) return false;

  const dir = path.join(imagesDir, id);
  const target = path.join(dir, base);
  const [realDir, realTarget] = await Promise.all([
    realpath(dir).catch(() => null),
    realpath(target).catch(() => null),
  ]);
  if (!realDir || !realTarget || !realTarget.startsWith(realDir + path.sep)) {
    return false;
  }

  try {
    await rm(realTarget);
    return true;
  } catch (err) {
    logger.warn('Failed to remove old icon', {
      target: realTarget,
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** Recursively check whether an arbitrary manifest value references target. */
function referencesValue(value: unknown, target: string, depth = 0): boolean {
  if (depth > 10) return false;
  if (typeof value === 'string') return value === target;
  if (Array.isArray(value)) {
    return value.some((item) => referencesValue(item, target, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some((item) => referencesValue(item, target, depth + 1));
  }
  return false;
}

/**
 * Remove a previous icon when nothing in the updated manifest still references
 * it. Best-effort: failures never block the update.
 */
export async function cleanupIcon(
  imagesDir: string,
  id: string,
  oldValue: unknown,
  manifest: Manifest,
): Promise<void> {
  if (typeof oldValue !== 'string' || !oldValue.startsWith('images/')) return;
  if (referencesValue(manifest, oldValue)) return;

  await removeIcon(imagesDir, id, oldValue);
}
