import fs from 'node:fs';
import path from 'node:path';
import { db } from '@/db/client';
import { games, servers, serverConfigs } from '@/db/schema';
import {
  imageUrlToPath,
  archiveUrlToPath,
  serverArchiveUrlToPath,
  serverConfigUrlToPath,
} from '@/middleware/upload';

export const GAME_FILE_FIELDS = ['archive', 'icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const;

function localUploadPath(url: string): string | null {
  return imageUrlToPath(url) ?? archiveUrlToPath(url) ?? serverArchiveUrlToPath(url) ?? serverConfigUrlToPath(url);
}

/** Absolute URLs may alias this host; retain their files regardless of origin. */
export function referencedUploadPath(url: string): string | null {
  try {
    const pathname = new URL(url, 'http://uploads.local').pathname;
    return localUploadPath(path.posix.normalize(decodeURIComponent(pathname)));
  } catch {
    return null;
  }
}

/** Call only after successful row mutations. No async gap between reads and unlink. */
export function cleanupUnusedUploads(urls: Iterable<string | null | undefined>): void {
  const candidates = new Set<string>();
  for (const url of urls) {
    const filePath = url ? localUploadPath(url) : null;
    if (filePath) candidates.add(filePath);
  }
  if (!candidates.size) return;

  const references = new Set<string>();
  const retain = (url: string | null) => {
    const filePath = url ? referencedUploadPath(url) : null;
    if (filePath) references.add(filePath);
  };
  for (const row of db.select({
    archive: games.archive, icon: games.icon, logo: games.logo,
    headerImage: games.headerImage, imageCard: games.imageCard, heroImage: games.heroImage,
  }).from(games).all()) {
    for (const field of GAME_FILE_FIELDS) retain(row[field]);
  }
  for (const row of db.select({ archive: servers.archive }).from(servers).all()) retain(row.archive);
  for (const row of db.select({ url: serverConfigs.url, path: serverConfigs.path }).from(serverConfigs).all()) {
    retain(row.url);
    references.add(row.path);
  }

  for (const filePath of candidates) {
    if (references.has(filePath)) continue;
    try {
      fs.unlinkSync(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`Failed to remove unused upload: ${filePath}`, error);
      }
    }
  }
}
