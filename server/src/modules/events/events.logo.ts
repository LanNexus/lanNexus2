import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import multer from 'multer';
import { APP_ROOT } from '@/config';
import { MAX_ARTWORK_BYTES, rasterExtension, removeArtwork } from '@/modules/games/artwork-storage';
import { BadRequestError } from '@/shared/errors';
import { rasterizeSvgLogo } from '@/shared/utils/svg-logo';

const uploadDirectory = join(APP_ROOT, 'public', 'uploads', 'events');

export const uploadEventLogo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ARTWORK_BYTES, files: 1, fields: 7, fieldSize: 24 * 1024 },
}).single('logo');

export function eventLogoPath(url: string | null) {
  const filename = /^\/uploads\/events\/([a-f0-9-]{36}\.(?:png|jpg|gif|webp))$/.exec(url ?? '')?.[1];
  return filename ? join(uploadDirectory, filename) : null;
}

export async function saveEventLogo(file: Express.Multer.File) {
  const raster = rasterExtension(file.buffer.subarray(0, 12));
  const png = raster ? null : rasterizeSvgLogo(file.buffer);
  const extension = png ? '.png' : raster;
  if (!extension) throw new BadRequestError('Event logo must be a PNG, JPEG, GIF, WebP, or SVG image');
  const bytes = png ?? file.buffer;
  if (bytes.length > MAX_ARTWORK_BYTES) {
    throw new BadRequestError('The converted logo exceeds 5 MiB. Use a simpler SVG or a smaller image.');
  }

  const filename = `${crypto.randomUUID()}${extension}`;
  const path = join(uploadDirectory, filename);
  await mkdir(uploadDirectory, { recursive: true });
  try {
    await Bun.write(path, bytes);
    return `/uploads/events/${filename}`;
  } catch (error) {
    await removeArtwork([path]);
    throw error;
  }
}

export async function removeEventLogo(url: string | null) {
  const path = eventLogoPath(url);
  if (path) await removeArtwork([path]);
}
