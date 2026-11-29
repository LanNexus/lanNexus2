/**
 * RAWG API provider — game metadata search.
 *
 * RAWG provides: names, descriptions, genres, platforms, release dates,
 * ratings, screenshots, and background images.
 *
 * Docs: https://rawg.io/apidocs
 * Free tier: 20,000 requests/month.
 */

import { env } from '../../../../config';
import { InternalError, BadRequestError, BadGatewayError } from '../../../../shared/errors';
import type { FinderGame, FinderGameDetails } from '../types';
import { getIntegrationSettings } from '@/modules/integrations/integrations.service';

const BASE_URL = 'https://api.rawg.io/api';

interface RawgGame {
  id: number;
  slug: string;
  name: string;
  released: string | null;
  background_image: string | null;
  rating: number | null;
  genres: { name: string }[];
  platforms: { platform: { name: string } }[];
  short_screenshots: { id: number; image: string }[];
  description_raw?: string;
  tags?: { name: string }[];
  steam_appid?: string | null;
  stores?: { store: { name: string } }[];
}

interface RawgSearchResponse {
  count: number;
  results: RawgGame[];
}

interface RawgDetailResponse extends RawgGame {}

async function request<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const { rawgApiKey } = getIntegrationSettings();
  if (!rawgApiKey) {
    throw new InternalError('RAWG API key is not configured');
  }

  const url = new URL(`${BASE_URL}${path}`);
  url.searchParams.set('key', rawgApiKey);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(env.FINDER_HTTP_TIMEOUT_MS),
    });
  } catch {
    // Do not include the fetch error message: it can contain the request URL,
    // which carries the API key as a query parameter.
    throw new BadGatewayError('RAWG API request failed');
  }

  if (!res.ok) {
    throw new BadGatewayError(`RAWG API error: ${res.status} ${res.statusText || 'upstream error'}`);
  }

  try {
    return (await res.json()) as T;
  } catch {
    throw new BadGatewayError('RAWG API returned an invalid response');
  }
}

function mapGame(game: RawgGame, provider = 'rawg'): FinderGame {
  return {
    externalId: String(game.id),
    rawgId: String(game.id),
    name: game.name,
    description: null, // populated in getDetails
    genres: game.genres?.map((g) => g.name) ?? [],
    platforms: game.platforms?.map((p) => p.platform.name) ?? [],
    releaseDate: game.released ?? null,
    rating: game.rating ?? null,
    thumbnail: game.background_image ?? null,
    provider,
    onSteam: game.stores?.some((s) => s.store.name === 'Steam') ?? false,
    steamAppId: game.steam_appid != null ? String(game.steam_appid) : null,
  };
}

export const rawgProvider = {
  name: 'rawg',
  get configured() {
    return Boolean(getIntegrationSettings().rawgApiKey);
  },

  async search(query: string): Promise<FinderGame[]> {
    const data = await request<RawgSearchResponse>('/games', {
      search: query,
      page_size: '10',
    });
    return data.results.map((g) => mapGame(g));
  },

  async getDetails(externalId: string): Promise<FinderGameDetails> {
    if (!/^\d+$/.test(externalId)) {
      throw new BadRequestError('RAWG ID must be numeric');
    }
    const game = await request<RawgDetailResponse>(`/games/${externalId}`);
    return {
      ...mapGame(game),
      description: game.description_raw ?? null,
      screenshots: game.short_screenshots?.map((s) => s.image) ?? [],
      steamAppId: game.steam_appid != null ? String(game.steam_appid) : null,
      onSteam: game.stores?.some((s) => s.store.name === 'Steam') ?? false,
    };
  },
};
