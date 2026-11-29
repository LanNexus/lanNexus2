import { createHash } from 'node:crypto';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Game } from '@/db/schema';
import { UPLOAD_DIR } from '@/middleware/upload';
import { downloadArtwork, MAX_ARTWORK_BYTES, rasterExtension } from '@/modules/games/artwork-storage';
import { eventLogoPath } from '@/modules/events/events.logo';
import { BadRequestError } from '@/shared/errors';

const fields = ['imageCard', 'headerImage', 'heroImage', 'icon', 'logo'] as const;
const MAX_CLOUD_ARTWORK_BYTES = 32 * 1024 * 1024;
// A 2048px SVG logo can be rasterized to a PNG larger than the input upload limit.
const MAX_BRAND_LOGO_BYTES = 17 * 1024 * 1024;
type GameArtwork = Pick<Game, 'id' | typeof fields[number]>;

async function readImage(filename: string) {
  const info = await lstat(filename);
  if (!info.isFile() || info.size > MAX_ARTWORK_BYTES) return null;
  const bytes = Buffer.from(await Bun.file(filename).slice(0, MAX_ARTWORK_BYTES + 1).arrayBuffer());
  return bytes.length <= MAX_ARTWORK_BYTES && rasterExtension(bytes.subarray(0, 12)) ? bytes : null;
}

export async function prepareCloudArtwork(
  games: GameArtwork[], events: { id: string; logoUrl: string | null }[],
  logoUrl: string | null, featuredGameIds: Set<string>, eventGameIds: Set<string>, signal: AbortSignal,
) {
  const artwork: Record<string, string> = {};
  const byGame = new Map<string, string>();
  const byEvent = new Map<string, string>();
  const gameIcons = new Map<string, string>();
  const featured = new Map<string, { hero?: string; logo?: string }>();
  const sources = new Map<string, string | null>();
  let bytesUsed = 0;
  let unavailable = 0;
  let directory: string | undefined;

  function storeArtwork(bytes: Buffer) {
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (!Object.hasOwn(artwork, hash)) {
      bytesUsed += bytes.length;
      if (bytesUsed > MAX_CLOUD_ARTWORK_BYTES) {
        throw new BadRequestError('Cloud catalog artwork exceeds the 32 MiB limit');
      }
      artwork[hash] = bytes.toString('base64');
    }
    return hash;
  }

  async function loadArtwork(source: string) {
    const localName = /^\/uploads\/games\/([a-zA-Z0-9_-][a-zA-Z0-9._-]*)$/.exec(source)?.[1];
    if (localName) return readImage(join(UPLOAD_DIR, localName));
    if (!/^https?:\/\//i.test(source)) return null;
    directory ??= await mkdtemp(join(tmpdir(), 'lannexus-cloud-artwork-'));
    const file = await downloadArtwork(source, { directory, signal });
    try {
      return await readImage(file.path);
    } finally {
      await rm(file.path, { force: true });
    }
  }

  async function resolveArtwork(value: string | null) {
    const source = value?.trim();
    if (!source) return undefined;
    let hash = sources.get(source);
    if (hash === undefined) {
      const bytes = await loadArtwork(source).catch(() => null);
      signal.throwIfAborted();
      hash = bytes ? storeArtwork(bytes) : null;
      sources.set(source, hash);
    }
    return hash ?? undefined;
  }

  try {
    let logo: string | undefined;
    if (logoUrl) {
      const prefix = /^data:image\/(?:png|jpeg|gif|webp);base64,/.exec(logoUrl);
      const encoded = prefix ? logoUrl.slice(prefix[0].length) : '';
      if (encoded.length > 4 * Math.ceil(MAX_BRAND_LOGO_BYTES / 3)) {
        throw new BadRequestError('Cloud branding logo exceeds the 17 MiB limit');
      }
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.length > MAX_BRAND_LOGO_BYTES || !rasterExtension(bytes.subarray(0, 12)) || bytes.toString('base64') !== encoded) {
        throw new BadRequestError('Cloud branding logo is not a supported image');
      }
      logo = storeArtwork(bytes);
    }

    for (const game of games) {
      signal.throwIfAborted();
      const candidates = fields.map(field => game[field]?.trim()).filter((source): source is string => Boolean(source));
      for (const source of candidates) {
        const hash = await resolveArtwork(source);
        if (hash) {
          byGame.set(game.id, hash);
          break;
        }
      }
      if (candidates.length && !byGame.has(game.id)) unavailable++;
      if (eventGameIds.has(game.id)) {
        const icon = await resolveArtwork(game.icon);
        if (icon) gameIcons.set(game.id, icon);
      }
      if (featuredGameIds.has(game.id)) {
        featured.set(game.id, {
          hero: await resolveArtwork(game.heroImage) ?? await resolveArtwork(game.headerImage),
          logo: await resolveArtwork(game.logo),
        });
      }
    }
    for (const event of events) {
      signal.throwIfAborted();
      if (!event.logoUrl) continue;
      const path = eventLogoPath(event.logoUrl);
      const bytes = path ? await readImage(path).catch(() => null) : null;
      signal.throwIfAborted();
      if (bytes) byEvent.set(event.id, storeArtwork(bytes));
      else unavailable++;
    }
    return { artwork, byGame, byEvent, gameIcons, logo, featured, unavailable };
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
