import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getHeader, setResponseHeader, createError, type H3Event } from 'h3';
import { z } from 'zod';
import type { CatalogEvent, EventSummary, GameIcon } from '#shared/catalog';

export const MAX_METADATA_BYTES = 4 * 1024 * 1024;
export const MAX_CATALOG_BYTES = 48 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_LOGO_BYTES = 17 * 1024 * 1024;
const MAX_ARTWORK_BYTES = 32 * 1024 * 1024;

const entry = z.object({
  name: z.string(),
  description: z.string().nullable(),
}).strict();
const entries = entry.array().max(10_000);
export const imageIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
const illustratedEntry = entry.extend({ image: imageIdSchema.optional() });
const illustratedEntries = illustratedEntry.array().max(10_000);
const gameEntries = illustratedEntry.extend({
  hero: imageIdSchema.optional(), logo: imageIdSchema.optional(), icon: imageIdSchema.optional(),
}).array().max(10_000);
const gameIndex = z.number().int().nonnegative().max(9999);
const ticketTypes = z.object({
  name: z.string().trim().min(1).max(120),
  pricing: z.enum(['fixed', 'pay-what-you-want']),
  price: z.string().trim().max(100).nullable(),
}).strict().refine(ticket => ticket.pricing !== 'fixed' || Boolean(ticket.price)).array().max(20);
const eventEntries = illustratedEntry.extend({
  id: z.string().uuid().optional(),
  venue: z.string().max(500).nullable().optional(),
  prices: z.string().max(1000).nullable().optional(),
  ticketTypes: ticketTypes.optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
  featuredGame: gameIndex.optional(),
  featuredGames: gameIndex.array().max(10_000).optional(),
}).array().max(10_000).refine(events => {
  const ids = events.flatMap(event => event.id ? [event.id] : []);
  return new Set(ids).size === ids.length;
}, 'Duplicate event IDs');
const activityEntries = entry.extend({
  eventIndex: z.number().int().nonnegative().max(9999).optional(),
  gameIndex: gameIndex.optional(),
  startTime: z.string().datetime().optional(),
  endTime: z.string().datetime().optional(),
}).array().max(10_000);

export const catalogSchema = z.discriminatedUnion('version', [
  z.object({
    version: z.literal(1), games: entries, servers: entries, events: entries, activities: entries,
  }).strict(),
  z.object({
    version: z.literal(2), games: gameEntries, servers: illustratedEntries, events: eventEntries, activities: activityEntries,
    branding: z.object({
      name: z.string().trim().min(1).max(255),
      logo: imageIdSchema.optional(),
      slogan: z.string().trim().min(1).max(120).optional(),
      description: z.string().trim().min(1).max(2000).optional(),
    }).strict().optional(),
    artwork: z.record(imageIdSchema, z.string().min(1).max(4 * Math.ceil(MAX_LOGO_BYTES / 3))),
  }).strict(),
]);

type Catalog = z.infer<typeof catalogSchema>;
export type PublishedEvent = z.infer<typeof eventEntries>[number];
let cached: { key: string; catalog: Promise<Catalog> } | undefined;

export function eventGameIndexes(event: z.infer<typeof eventEntries>[number]) {
  return event.featuredGames ?? (event.featuredGame === undefined ? [] : [event.featuredGame]);
}

export function imageMime(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function validateArtwork(catalog: Extract<Catalog, { version: 2 }>) {
  const referenced = new Set<string>();
  for (const { image } of [...catalog.games, ...catalog.servers, ...catalog.events]) {
    if (image) referenced.add(image);
  }
  for (const game of catalog.games) {
    if (game.hero) referenced.add(game.hero);
    if (game.logo) referenced.add(game.logo);
    if (game.icon) referenced.add(game.icon);
  }
  const logo = catalog.branding?.logo;
  const logoOnly = logo && !referenced.has(logo) ? logo : undefined;
  if (logo) referenced.add(logo);

  let totalBytes = 0;
  for (const [id, encoded] of Object.entries(catalog.artwork)) {
    if (!referenced.delete(id)) return false;
    const bytes = Buffer.from(encoded, 'base64');
    totalBytes += bytes.length;
    const limit = id === logoOnly ? MAX_LOGO_BYTES : MAX_IMAGE_BYTES;
    if (totalBytes > MAX_ARTWORK_BYTES || bytes.length > limit || !imageMime(bytes) ||
        bytes.toString('base64') !== encoded || createHash('sha256').update(bytes).digest('hex') !== id) {
      return false;
    }
  }
  return referenced.size === 0;
}

export function catalogArtworkUrl(id: string) {
  return `/api/catalog-artwork/${id}`;
}

export function browseGameIcon(game?: { name: string; icon?: string }): GameIcon | undefined {
  return game?.icon ? { name: game.name, imageUrl: catalogArtworkUrl(game.icon) } : undefined;
}

export function browseEvent({ name, description, image, venue, prices, ticketTypes }: PublishedEvent): CatalogEvent {
  return {
    name, description, venue,
    prices: prices === undefined ? undefined : prices?.replaceAll('$', '').trim() || null,
    ticketTypes: ticketTypes?.map(ticket => {
      const price = ticket.price?.replaceAll('$', '').trim() || null;
      const free = price === null || /^free$/i.test(price) || Number(price) === 0;
      return { ...ticket, price: free ? (ticket.pricing === 'fixed' ? 'Free' : null) : price };
    }),
    ...(image ? { imageUrl: catalogArtworkUrl(image) } : {}),
  };
}

export function catalogEventId(event: PublishedEvent, index: number) {
  return event.id ?? `legacy-${createHash('sha256')
    .update(JSON.stringify([index, event.name, event.startDate]))
    .digest('hex')}`;
}

export function summarizeEvent(entry: PublishedEvent, index: number, now: number): EventSummary {
  const { name, description, venue, image, startDate, endDate } = entry;
  return {
    id: catalogEventId(entry, index), name, description, venue, startDate, endDate,
    isPast: Boolean(endDate && Date.parse(endDate) <= now),
    ...(image ? { imageUrl: catalogArtworkUrl(image) } : {}),
  };
}

export function scheduleTime(value?: string) {
  return value ? Date.parse(value) : Number.POSITIVE_INFINITY;
}

export async function readCatalog(filename: string) {
  try {
    const info = await stat(filename, { bigint: true });
    if (!info.isFile() || info.size > MAX_CATALOG_BYTES) throw new Error('Invalid Cloud catalog file');
    // Uploads atomically replace the file. Image and page requests share the parsed snapshot.
    const key = `${filename}:${info.dev}:${info.ino}:${info.mtimeNs}:${info.size}`;
    if (cached?.key === key) return await cached.catalog;
    const loaded = readFile(filename, 'utf8').then(text => catalogSchema.parse(JSON.parse(text)));
    cached = { key, catalog: loaded };
    try {
      return await loaded;
    } catch (error) {
      if (cached?.catalog === loaded) cached = undefined;
      throw error;
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

export function browseCatalogPath(event: H3Event) {
  const { catalogVisibility, catalogPath } = useRuntimeConfig(event);
  return catalogVisibility === 'public' || (import.meta.dev && catalogVisibility === 'local')
    ? resolve(catalogPath)
    : null;
}

export function requireCatalogAccess(event: H3Event, authorizationHeader = 'authorization') {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  const { catalogToken, catalogPath } = useRuntimeConfig(event);
  if (!/^[A-Za-z0-9_-]{32,512}$/.test(catalogToken)) {
    throw createError({ statusCode: 503, statusMessage: 'Cloud catalog is not configured' });
  }

  const token = /^Bearer ([A-Za-z0-9_-]{32,512})$/i.exec(getHeader(event, authorizationHeader) ?? '')?.[1];
  if (!token || !timingSafeEqual(
    createHash('sha256').update(token).digest(),
    createHash('sha256').update(catalogToken).digest(),
  )) {
    setResponseHeader(event, 'WWW-Authenticate', 'Bearer');
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' });
  }
  return resolve(catalogPath);
}
