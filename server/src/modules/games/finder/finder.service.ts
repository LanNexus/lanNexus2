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
import { InternalError, BadGatewayError, BadRequestError } from '../../../shared/errors';
import { db } from '../../../db/client';
import { games } from '../../../db/schema';
import { eq } from 'drizzle-orm';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { UPLOAD_BASE_URL, UPLOAD_DIR } from '../../../middleware/upload';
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
  const active = SEARCH_PROVIDERS.filter((name) => providers[name].configured);
  if (active.length === 0) {
    throw new InternalError('No game finder providers are configured');
  }

  const results = await Promise.allSettled(
    active.map((name) => providers[name].search(query.search)),
  );

  const items: FinderGame[] = [];
  const failed: string[] = [];
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') {
      items.push(...result.value);
    } else {
      failed.push(active[i]!);
    }
  });

  if (items.length === 0 && failed.length > 0) {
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
  return getProvider(provider).getDetails(externalId);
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

async function downloadAsset(asset: FinderAsset | undefined): Promise<string | null> {
  if (!asset) return null;
  const res = await fetch(asset.url);
  if (!res.ok) return null;
  const ext = asset.url.split('.').pop()?.split('?')[0] || 'png';
  const filename = `${crypto.randomUUID()}.${ext}`;
  const blob = await res.blob();
  await Bun.write(path.join(UPLOAD_DIR, filename), blob);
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

  // Prefer RAWG metadata when both IDs are present, preserving existing
  // behavior. IGDB is used when RAWG is unavailable or not configured.
  let details: FinderGameDetails;
  if (input.rawgId && rawgProvider.configured) {
    details = await rawgProvider.getDetails(input.rawgId);
  } else if (input.igdbId && igdbProvider.configured) {
    details = await igdbProvider.getDetails(input.igdbId);
  } else {
    throw new BadRequestError('No metadata provider is available for this import');
  }

  let assets: FinderAssets = { grids: [], heroes: [], logos: [], icons: [] };
  if (input.sgdbId && steamgridDbProvider.configured) {
    assets = await steamgridDbProvider.getAssets!(input.sgdbId);
  }

  const downloaded: string[] = [];
  async function downloadSelectedAsset(asset: FinderAsset | undefined): Promise<string | null> {
    const url = await downloadAsset(asset);
    if (url) downloaded.push(url);
    return url;
  }

  // Download selected assets (or top picks if none specified)
  const findAsset = (list: FinderAsset[], id: number | undefined): FinderAsset | undefined =>
    id ? list.find((a: FinderAsset) => a.id === id) : list[0];

  const [imageCard, heroImage, logo, icon] = await Promise.all([
    downloadSelectedAsset(findAsset(assets.grids, input.assets?.grid)),
    downloadSelectedAsset(findAsset(assets.heroes, input.assets?.hero)),
    downloadSelectedAsset(findAsset(assets.logos, input.assets?.logo)),
    downloadSelectedAsset(findAsset(assets.icons, input.assets?.icon)),
  ]);

  const id = crypto.randomUUID();
  const overrides = input.overrides ?? {};

  try {
    await db.insert(games).values({
      id,
      steamGridDbId: input.sgdbId || null,
      steamAppId: input.steamAppId || details.steamAppId || null,
      rawgId: input.rawgId || details.rawgId || null,
      igdbId: input.igdbId || details.igdbId || null,
      name: overrides.name ?? details.name,
      description:
        overrides.description ??
        details.description?.replace(/\r\n/g, '\n').replace(/\r/g, '\n') ??
        null,
      type: overrides.type ?? mapGenreToType(details.genres),
      status: overrides.status ?? 'Draft',
      imageCard,
      heroImage,
      logo,
      icon,
    });
  } catch (err) {
    // Do not leave orphaned downloads behind if the insert fails.
    for (const url of downloaded) {
      try {
        fs.unlinkSync(path.join(APP_ROOT, 'public', url));
      } catch {
        // Ignore cleanup failures — the original error matters more.
      }
    }
    throw err;
  }

  const [game] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  const resource = GameResource.make(game!);
  broadcast({ type: 'game:created', payload: resource as never });
  return resource;
}

export type { FinderGame, FinderGameDetails, FinderAssets, FinderAsset };
export type { SteamMatch } from './providers/steam';
