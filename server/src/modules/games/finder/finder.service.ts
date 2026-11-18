/**
 * Game finder service — orchestrates multiple game data providers.
 *
 * Usage:
 *   - Search across RAWG + IGDB: `searchFinder(query)`
 *   - Get details from a specific provider: `getFinderDetails(provider, externalId)`
 *   - Get SteamGridDB artwork: `getFinderAssets(externalId)`
 *   - Import: `importGame({ rawgId | igdbId, sgdbId, selectedAssets })`
 */

import { env, APP_ROOT } from '../../../config';
import { InternalError, BadGatewayError, BadRequestError, ConflictError } from '../../../shared/errors';
import { db } from '../../../db/client';
import { games } from '../../../db/schema';
import { eq, or } from 'drizzle-orm';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { UPLOAD_BASE_URL, UPLOAD_DIR } from '../../../middleware/upload';
import { safeFetch, streamResponseToFile } from '../../repos/importer/remote-fetch';
import { broadcast } from '../../../ws';
import { rawgProvider } from './providers/rawg';
import { igdbProvider } from './providers/igdb';
import { steamgridDbProvider } from './providers/steamgriddb';
import { searchSteamStore } from './providers/steam';
import { mergeAndRankFinderGames } from './merge';
import type { FinderGame, FinderGameDetails, FinderAssets, FinderAsset, GameFinderProvider } from './types';
import type { SearchImportQuery, GetAssetsQuery, ImportGameInput } from '../games.validation';
import type { SteamMatch } from './providers/steam';

/** Provider registry — add new providers here. */
const providers: Record<string, GameFinderProvider> = {
  rawg: rawgProvider,
  igdb: igdbProvider,
  steamgriddb: steamgridDbProvider,
};

export type ProviderName = keyof typeof providers;

/** Metadata providers queried during search, in priority order. */
const SEARCH_PROVIDERS = ['rawg', 'igdb'] as const;

/**
 * Simple circuit breaker. After an upstream failure a provider is skipped for
 * a short cooldown so one outage does not stall every search for the full
 * request timeout. State is in-process and resets on restart.
 */
const CIRCUIT_FAILURE_THRESHOLD = 2;
const CIRCUIT_COOLDOWN_MS = 60_000;
const circuitState = new Map<string, { failures: number; cooldownUntil: number }>();

function isProviderDown(name: string): boolean {
  const entry = circuitState.get(name);
  if (!entry) return false;
  if (entry.cooldownUntil <= Date.now()) {
    // Cooldown expired — reset so the provider starts fresh.
    circuitState.delete(name);
    return false;
  }
  return true;
}

function markProviderFailure(name: string): void {
  const entry = circuitState.get(name) ?? { failures: 0, cooldownUntil: 0 };
  entry.failures += 1;
  if (entry.failures >= CIRCUIT_FAILURE_THRESHOLD) {
    entry.cooldownUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    console.warn(
      `Game finder provider ${name} disabled for ${CIRCUIT_COOLDOWN_MS / 1000}s after ${entry.failures} consecutive failures`,
    );
  }
  circuitState.set(name, entry);
}

function markProviderUp(name: string): void {
  circuitState.delete(name);
}

function getProvider(name: ProviderName): GameFinderProvider {
  const provider = providers[name];
  if (!provider) {
    throw new InternalError(`Unknown provider: ${name}`);
  }
  if (!provider.configured) {
    throw new InternalError(`${name} provider is not configured`);
  }
  return provider;
}

/** Check which providers are configured and ready. */
export function getProviderStatus(): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(providers).map(([name, p]) => [name, p.configured]),
  );
}

/**
 * Search across every configured metadata provider and merge the results.
 * A provider failing does not fail the whole search as long as at least
 * one provider returns results.
 */
export async function searchFinder(query: SearchImportQuery): Promise<{ items: FinderGame[] }> {
  const configured = SEARCH_PROVIDERS.filter((name) => providers[name]!.configured);
  if (configured.length === 0) {
    throw new InternalError('No game finder providers are configured');
  }

  // Skip providers that recently failed. If every provider is on cooldown,
  // try them anyway so a cooldown never permanently blocks recovery.
  const active = configured.filter((name) => !isProviderDown(name));
  if (active.length === 0) {
    // Half-open probe: try one provider so a cooldown never blocks recovery.
    active.push(configured[0]!);
  }

  const results = await Promise.allSettled(
    active.map((name) => providers[name]!.search(query.search)),
  );

  const items: FinderGame[] = [];
  const failed: string[] = [];
  results.forEach((result, i) => {
    const name = active[i]!;
    if (result.status === 'fulfilled') {
      items.push(...result.value);
      markProviderUp(name);
    } else {
      failed.push(name);
      markProviderFailure(name);
    }
  });

  // Only report an outage if every provider we queried failed. A provider
  // returning a legitimate empty result is not an error.
  if (items.length === 0 && failed.length === active.length) {
    throw new BadGatewayError(`Game finder search failed for: ${failed.join(', ')}`);
  }
  if (failed.length > 0) {
    console.warn(`Game finder search partially failed for: ${failed.join(', ')}`);
  }

  return { items: mergeAndRankFinderGames(items, query.search) };
}

/** Get full game details from a specific provider. */
export async function getFinderDetails(
  provider: ProviderName,
  externalId: string,
): Promise<FinderGameDetails> {
  if (isProviderDown(provider)) {
    throw new BadGatewayError(`${provider} provider is temporarily unavailable`);
  }
  try {
    const details = await getProvider(provider).getDetails(externalId);
    markProviderUp(provider);
    return details;
  } catch (err) {
    if (err instanceof BadGatewayError) {
      markProviderFailure(provider);
    }
    throw err;
  }
}

/** Search Steam Store by name to find Steam App ID. */
export async function searchSteamStoreByName(query: SearchImportQuery): Promise<{ items: SteamMatch[] }> {
  const items = await searchSteamStore(query.search);
  return { items };
}

/** Search SteamGridDB by name to find a matching game ID for artwork. */
export async function searchSteamGridDbByName(query: SearchImportQuery): Promise<{ items: FinderGame[] }> {
  const provider = steamgridDbProvider;
  if (!provider.configured) {
    throw new InternalError('SteamGridDB provider is not configured');
  }
  const items = await provider.search(query.search);
  return { items };
}

/** Get artwork assets from SteamGridDB. */
export async function getFinderAssets(gameId: string): Promise<FinderAssets> {
  const provider = getProvider('steamgriddb');
  const assetsFn = (provider as GameFinderProvider & { getAssets: NonNullable<GameFinderProvider['getAssets']> }).getAssets;
  if (!assetsFn) {
    throw new InternalError('SteamGridDB does not support asset retrieval');
  }
  return assetsFn(gameId);
}

/** Get icon for a SteamGridDB game. */
export async function getFinderIcon(gameId: string): Promise<{ icon: string | null }> {
  try {
    const assets = await getFinderAssets(gameId);
    return { icon: assets.icons[0]?.thumb ?? null };
  } catch {
    return { icon: null };
  }
}

/** Max size of a downloaded artwork asset. */
const MAX_ASSET_BYTES = 20 * 1024 * 1024;

/** Only raster image extensions are stored; anything else is rejected. */
const ALLOWED_ASSET_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);

/**
 * Download an artwork asset into the public uploads directory.
 * Returns the public URL, or null if the asset cannot be fetched safely.
 */
async function downloadAsset(asset: FinderAsset | undefined): Promise<string | null> {
  if (!asset) return null;

  const rawUrl = asset.url.startsWith('//') ? `https:${asset.url}` : asset.url;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  const ext = parsed.pathname.split('.').pop()?.toLowerCase() ?? '';
  if (!ALLOWED_ASSET_EXTENSIONS.has(ext)) return null;

  let res: Response;
  try {
    res = await safeFetch(rawUrl, {
      timeoutMs: env.FINDER_HTTP_TIMEOUT_MS,
      denyPrivate: true,
      accept: 'image/*',
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;

  const filename = `${crypto.randomUUID()}.${ext}`;
  const destination = path.join(UPLOAD_DIR, filename);
  try {
    await streamResponseToFile(res, destination, MAX_ASSET_BYTES);
  } catch {
    try {
      fs.unlinkSync(destination);
    } catch {
      // Ignore cleanup failures.
    }
    return null;
  }
  return `${UPLOAD_BASE_URL}/${filename}`;
}

/** Map provider genre names to internal game types. */
function mapGenreToType(genres: string[]): string {
  const typeMap: Record<string, string> = {
    // RAWG genre names
    'action': 'Action',
    'adventure': 'Adventure',
    'rpg': 'RPG',
    'strategy': 'Strategy',
    'simulation': 'Simulation',
    'racing': 'Racing',
    'sports': 'Sports',
    'puzzle': 'Puzzle',
    'platformer': 'Platformer',
    'shooter': 'FPS',
    'massively multiplayer': 'MMO',
    // IGDB genre names
    'role-playing (rpg)': 'RPG',
    'sport': 'Sports',
    'platform': 'Platformer',
    'point-and-click': 'Adventure',
    'visual novel': 'Adventure',
    'turn-based (tbs)': 'Strategy',
    'tactical': 'Strategy',
    'management': 'Simulation',
    'fighting': 'Action',
    "beat 'em up": 'Action',
    "hack and slash/beat 'em up": 'Action',
    'arcade': 'Action',
    'indie': 'Other',
    'music': 'Other',
    'educational': 'Other',
    'card & board game': 'Other',
    'quiz/trivia': 'Other',
  };

  for (const genre of genres) {
    const mapped = typeMap[genre.toLowerCase()];
    if (mapped) return mapped;
  }
  return 'Other';
}

/**
 * Import a game.
 *
 * - Fetches metadata from RAWG (preferred) or IGDB
 * - Downloads artwork from SteamGridDB when a match is available
 * - Applies any user overrides from the confirm form
 * - Creates a game record with merged data
 */
export async function importGame(input: ImportGameInput) {
  const { GameResource } = await import('../games.resource');

  // Reject duplicate imports (matched on either provider ID).
  const duplicateConditions = [];
  if (input.rawgId) duplicateConditions.push(eq(games.rawgId, input.rawgId));
  if (input.igdbId) duplicateConditions.push(eq(games.igdbId, input.igdbId));
  if (duplicateConditions.length > 0) {
    const [existing] = await db
      .select({ id: games.id })
      .from(games)
      .where(or(...duplicateConditions))
      .limit(1);
    if (existing) {
      throw new ConflictError('This game has already been imported');
    }
  }

  // Prefer RAWG metadata when both IDs are present, preserving existing
  // behavior. If RAWG is unavailable, fall back to IGDB so an upstream
  // outage does not block the import.
  const candidates: Array<{ id: string; provider: GameFinderProvider; name: string }> = [];
  if (input.rawgId && rawgProvider.configured) {
    candidates.push({ id: input.rawgId, provider: rawgProvider, name: 'rawg' });
  }
  if (input.igdbId && igdbProvider.configured) {
    candidates.push({ id: input.igdbId, provider: igdbProvider, name: 'igdb' });
  }

  let details: FinderGameDetails | undefined;
  let lastError: unknown;
  for (const { id, provider, name } of candidates) {
    if (isProviderDown(name)) continue;
    try {
      details = await provider.getDetails(id);
      markProviderUp(name);
      break;
    } catch (err) {
      lastError = err;
      if (err instanceof BadGatewayError) {
        markProviderFailure(name);
      }
    }
  }

  if (!details) {
    if (lastError) throw lastError;
    if (candidates.length > 0) {
      throw new BadGatewayError('All metadata providers are temporarily unavailable');
    }
    throw new BadRequestError('No metadata provider is available for this import');
  }

  let assets: FinderAssets = { grids: [], heroes: [], logos: [], icons: [] };
  if (input.sgdbId && steamgridDbProvider.configured) {
    try {
      assets = await steamgridDbProvider.getAssets!(input.sgdbId);
    } catch {
      // Artwork is optional — a SteamGridDB outage should not block the import.
      assets = { grids: [], heroes: [], logos: [], icons: [] };
    }
  }

  const downloaded: string[] = [];
  const removeDownload = (url: string) => {
    try {
      fs.unlinkSync(path.join(APP_ROOT, 'public', url));
    } catch {
      // Ignore cleanup failures.
    }
  };
  const cleanupDownloads = () => {
    for (const url of downloaded) removeDownload(url);
  };

  async function downloadSelectedAsset(asset: FinderAsset | undefined): Promise<string | null> {
    const url = await downloadAsset(asset);
    if (url) downloaded.push(url);
    return url;
  }

  // Download selected assets (or top picks if none specified)
  const findAsset = (list: FinderAsset[], id: number | undefined): FinderAsset | undefined =>
    id ? list.find((a: FinderAsset) => a.id === id) : list[0];

  let imageCard: string | null = null;
  let heroImage: string | null = null;
  let logo: string | null = null;
  let icon: string | null = null;
  try {
    [imageCard, heroImage, logo, icon] = await Promise.all([
      downloadSelectedAsset(findAsset(assets.grids, input.assets?.grid)),
      downloadSelectedAsset(findAsset(assets.heroes, input.assets?.hero)),
      downloadSelectedAsset(findAsset(assets.logos, input.assets?.logo)),
      downloadSelectedAsset(findAsset(assets.icons, input.assets?.icon)),
    ]);
  } catch (err) {
    cleanupDownloads();
    throw err;
  }

  const id = crypto.randomUUID();
  const o = input.overrides ?? {};

  // User-supplied images from the confirm form take precedence over the
  // downloaded SteamGridDB artwork.
  const finalIcon = o.icon ?? icon;
  const finalLogo = o.logo ?? logo;
  const finalHeaderImage = o.headerImage ?? null;
  const finalImageCard = o.imageCard ?? imageCard;
  const finalHeroImage = o.heroImage ?? heroImage;

  // Remove any downloaded artwork that was overridden.
  const used = new Set(
    [finalIcon, finalLogo, finalHeaderImage, finalImageCard, finalHeroImage].filter(
      (value): value is string => Boolean(value),
    ),
  );
  for (const url of downloaded) {
    if (!used.has(url)) removeDownload(url);
  }

  try {
    await db.insert(games).values({
      id,
      steamGridDbId: input.sgdbId || null,
      steamAppId: input.steamAppId || details.steamAppId || null,
      rawgId: input.rawgId || details.rawgId || null,
      igdbId: input.igdbId || details.igdbId || null,
      name: o.name ?? details.name,
      description:
        o.description !== undefined
          ? o.description
          : (details.description?.replace(/\r\n/g, '\n').replace(/\r/g, '\n') ?? null),
      type: o.type ?? mapGenreToType(details.genres),
      platform: o.platform ?? 'archive',
      status: o.status ?? 'Draft',
      needsKey: o.needsKey ?? false,
      executable: o.executable ?? null,
      executables: o.executables ?? null,
      gamedigType: o.gamedigType ?? null,
      queryPort: o.queryPort ?? null,
      install: o.install ?? null,
      uninstall: o.uninstall ?? null,
      play: o.play ?? null,
      stop: o.stop ?? null,
      query: o.query ?? null,
      installBlockly: o.installBlockly ?? null,
      uninstallBlockly: o.uninstallBlockly ?? null,
      playBlockly: o.playBlockly ?? null,
      stopBlockly: o.stopBlockly ?? null,
      queryBlockly: o.queryBlockly ?? null,
      archive: o.archive ?? null,
      icon: finalIcon,
      logo: finalLogo,
      headerImage: finalHeaderImage,
      imageCard: finalImageCard,
      heroImage: finalHeroImage,
    });
  } catch (err) {
    // Do not leave orphaned downloads behind if the insert fails.
    cleanupDownloads();
    throw err;
  }

  const [game] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  const resource = GameResource.make(game!);
  broadcast({ type: 'game:created', payload: resource as never });
  return resource;
}

export type { FinderGame, FinderGameDetails, FinderAssets, FinderAsset };
export type { SteamMatch } from './providers/steam';
