import crypto from 'node:crypto';
import path from 'node:path';
import { unlink } from 'node:fs/promises';
import { UPLOAD_BASE_URL, UPLOAD_DIR } from '@/middleware/upload';
import { BadRequestError, BadGatewayError } from '@/shared/errors';
import { steamgridDbProvider } from '@/modules/games/finder/providers/steamgriddb';
import type { DownloadArtworkInput } from '@/modules/games/games.validation';
import type { FinderAsset } from '@/modules/games/finder/types';

export async function downloadAsset(asset: FinderAsset | undefined): Promise<string | null> {
  if (!asset) return null;
  const res = await fetch(asset.url);
  if (!res.ok) return null;
  const ext = asset.url.split('.').pop()?.split('?')[0] || 'png';
  const filename = `${crypto.randomUUID()}.${ext}`;
  const blob = await res.blob();
  await Bun.write(path.join(UPLOAD_DIR, filename), blob);
  return `${UPLOAD_BASE_URL}/${filename}`;
}

const ARTWORK_FIELDS = [
  ['grid', 'grids', 'imageCard'],
  ['hero', 'heroes', 'heroImage'],
  ['logo', 'logos', 'logo'],
  ['icon', 'icons', 'icon'],
] as const;

export async function downloadFinderArtwork(input: DownloadArtworkInput) {
  const assets = await steamgridDbProvider.getAssets(input.sgdbId);
  const selected: { field: string; asset: FinderAsset }[] = [];
  for (const [key, category, field] of ARTWORK_FIELDS) {
    const id = input.assets[key];
    if (id === undefined) continue;
    const asset = assets[category].find((item) => item.id === id);
    if (!asset) throw new BadRequestError(`Selected ${key} artwork is no longer available`);
    selected.push({ field, asset });
  }

  const urls: Record<string, string> = {};
  try {
    for (const { field, asset } of selected) {
      const url = await downloadAsset(asset);
      if (!url) throw new BadGatewayError(`Failed to download ${field} artwork`);
      urls[field] = url;
    }
    return urls;
  } catch (error) {
    for (const url of Object.values(urls)) {
      try {
        await unlink(path.join(UPLOAD_DIR, path.basename(url)));
      } catch (cleanupError) {
        console.error('Failed to clean up downloaded artwork', cleanupError);
      }
    }
    throw error;
  }
}
