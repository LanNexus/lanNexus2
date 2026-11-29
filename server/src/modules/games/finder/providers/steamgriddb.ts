/**
 * SteamGridDB API provider — artwork (grids, heroes, logos, icons).
 *
 * SteamGridDB is the best source for custom game artwork:
 * grids (cards), heroes (banners), logos, and icons.
 *
 * Docs: https://www.steamgriddb.com/api/v2
 * Requires API key (free tier available).
 */

import { env } from '../../../../config';
import { InternalError, BadGatewayError } from '../../../../shared/errors';
import type { FinderGame, FinderGameDetails, FinderAssets, FinderAsset } from '../types';
import { getIntegrationSettings } from '@/modules/integrations/integrations.service';

const BASE_URL = 'https://www.steamgriddb.com/api/v2';

interface SteamGridDbAsset {
  id: number;
  score: number;
  style: string;
  url: string;
  thumb: string;
  tags: string[];
}

interface SteamGridDbResponse<T> {
  success: boolean;
  data: T;
}

interface SteamGridDbGame {
  id: number;
  name: string;
  types: string[];
  verified: boolean;
}

async function request<T>(path: string): Promise<T> {
  const { steamGridDbApiKey } = getIntegrationSettings();
  if (!steamGridDbApiKey) {
    throw new InternalError('SteamGridDB API key is not configured');
  }

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      headers: {
        Authorization: `Bearer ${steamGridDbApiKey}`,
      },
      signal: AbortSignal.timeout(env.FINDER_HTTP_TIMEOUT_MS),
    });
  } catch {
    throw new BadGatewayError('SteamGridDB API request failed');
  }

  if (!res.ok) {
    throw new BadGatewayError(
      `SteamGridDB API error: ${res.status} ${res.statusText || 'upstream error'}`,
    );
  }

  let json: SteamGridDbResponse<T>;
  try {
    json = (await res.json()) as SteamGridDbResponse<T>;
  } catch {
    throw new BadGatewayError('SteamGridDB API returned an invalid response');
  }
  if (!json.success) {
    throw new BadGatewayError('SteamGridDB API returned an error');
  }

  return json.data;
}

async function getAssetGrid(endpoint: string, gameId: number): Promise<FinderAsset[]> {
  const assets = await request<SteamGridDbAsset[]>(
    `${endpoint}/${gameId}?nsfw=false&humor=false`,
  );
  return assets
    .sort((a, b) => b.score - a.score)
    .map((a) => ({
      id: a.id,
      url: a.url,
      thumb: a.thumb,
      score: a.score,
      style: a.style,
    }));
}

async function getTopIcon(gameId: number): Promise<string | null> {
  try {
    const icons = await request<SteamGridDbAsset[]>(
      `/icons/game/${gameId}?nsfw=false&humor=false`,
    );
    if (!icons.length) return null;
    return icons.sort((a, b) => b.score - a.score)[0]?.thumb ?? null;
  } catch {
    return null;
  }
}

export const steamgridDbProvider = {
  name: 'steamgriddb',
  get configured() {
    return Boolean(getIntegrationSettings().steamGridDbApiKey);
  },

  async search(query: string): Promise<FinderGame[]> {
    const results = await request<SteamGridDbGame[]>(
      `/search/autocomplete/${encodeURIComponent(query)}`,
    );
    const games: FinderGame[] = results.map((g) => ({
      externalId: String(g.id),
      name: g.name,
      description: null,
      genres: [],
      platforms: g.types ?? [],
      releaseDate: null,
      rating: null,
      thumbnail: null,
      provider: 'steamgriddb',
    }));

    // Fetch top icon for each match in parallel
    const thumbnails = await Promise.all(
      results.map((g) => getTopIcon(g.id)),
    );
    games.forEach((g, i) => {
      g.thumbnail = thumbnails[i] ?? null;
    });

    return games;
  },

  async getDetails(externalId: string): Promise<FinderGameDetails> {
    const game = await request<SteamGridDbGame>(`/games/id/${externalId}`);
    return {
      externalId: String(game.id),
      name: game.name,
      description: null,
      genres: [],
      platforms: game.types ?? [],
      releaseDate: null,
      rating: null,
      thumbnail: null,
      provider: 'steamgriddb',
      screenshots: [],
      steamAppId: null,
      onSteam: false,
    };
  },

  async getAssets(externalId: string): Promise<FinderAssets> {
    const id = Number(externalId);
    const [grids, heroes, logos, icons] = await Promise.all([
      getAssetGrid('/grids/game', id),
      getAssetGrid('/heroes/game', id),
      getAssetGrid('/logos/game', id),
      getAssetGrid('/icons/game', id),
    ]);

    return { grids, heroes, logos, icons };
  },
};

export { type FinderAsset as SteamGridDbAsset };
