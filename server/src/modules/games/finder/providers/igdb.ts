/**
 * IGDB API provider — game metadata search.
 *
 * IGDB provides: names, summaries, genres, platforms, release dates,
 * ratings, covers, screenshots, and external service IDs (e.g. Steam).
 * Authentication is Twitch OAuth2 (client credentials).
 *
 * Docs: https://api-docs.igdb.com/
 * Rate limit: 4 requests per second.
 */

import { env } from '../../../../config';
import {
  InternalError,
  BadRequestError,
  NotFoundError,
  BadGatewayError,
} from '../../../../shared/errors';
import type { FinderGame, FinderGameDetails } from '../types';
import { getIntegrationSettings } from '@/modules/integrations/integrations.service';

const BASE_URL = 'https://api.igdb.com/v4';
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';

/** IGDB external_game category enum value for Steam. */
const STEAM_EXTERNAL_CATEGORY = 1;

/** Fields returned for both search and detail queries. */
const SEARCH_FIELDS = [
  'name',
  'summary',
  'genres.name',
  'platforms.name',
  'first_release_date',
  'cover.url',
  'rating',
  'external_games.category',
  'external_games.uid',
].join(',');

/** Detail queries additionally return screenshots. */
const DETAIL_FIELDS = `${SEARCH_FIELDS},screenshots.url`;

interface IgdbExternalGame {
  category?: number;
  uid?: string;
}

interface IgdbGame {
  id: number;
  name?: string;
  summary?: string;
  genres?: { name: string }[];
  platforms?: { name: string }[];
  first_release_date?: number;
  cover?: { url?: string };
  screenshots?: { url: string }[];
  rating?: number;
  external_games?: IgdbExternalGame[];
}

interface TwitchTokenResponse {
  access_token: string;
  expires_in: number;
}

interface ClientState {
  clientId: string;
  clientSecret: string;
  token?: { value: string; expiresAt: number };
  inflight?: Promise<string>;
}

let activeClient: ClientState | undefined;

function clientState(): ClientState {
  const { igdbClientId, igdbClientSecret } = getIntegrationSettings();
  if (!igdbClientId || !igdbClientSecret) {
    activeClient = undefined;
    throw new InternalError('IGDB credentials are not configured');
  }
  // Keep token and in-flight state together so a request started before a
  // credential change cannot overwrite the new client's cache.
  if (activeClient?.clientId !== igdbClientId || activeClient.clientSecret !== igdbClientSecret) {
    activeClient = { clientId: igdbClientId, clientSecret: igdbClientSecret };
  }
  return activeClient;
}

async function getAccessToken(client: ClientState): Promise<string> {
  if (client.token && client.token.expiresAt > Date.now()) {
    return client.token.value;
  }
  if (client.inflight) {
    return client.inflight;
  }

  client.inflight = (async () => {
    try {
      const url = new URL(TOKEN_URL);
      url.searchParams.set('client_id', client.clientId);
      url.searchParams.set('client_secret', client.clientSecret);
      url.searchParams.set('grant_type', 'client_credentials');

      let res: Response;
      try {
        res = await fetch(url.toString(), {
          method: 'POST',
          signal: AbortSignal.timeout(env.IGDB_HTTP_TIMEOUT_MS),
        });
      } catch {
        // The token URL carries the client secret; never surface fetch errors.
        throw new BadGatewayError('Twitch token request failed');
      }
      if (!res.ok) {
        throw new BadGatewayError(`Twitch token error: ${res.status}`);
      }

      const data = (await res.json()) as TwitchTokenResponse;
      // Refresh a few minutes early so a token never expires mid-request.
      const expiresAt = Date.now() + Math.max(data.expires_in - 300, 60) * 1000;
      client.token = { value: data.access_token, expiresAt };
      return data.access_token;
    } catch (error) {
      if (error instanceof BadGatewayError) throw error;
      throw new BadGatewayError('Twitch returned an invalid token response');
    }
  })().finally(() => { client.inflight = undefined; });

  return client.inflight;
}

async function request<T>(endpoint: string, query: string): Promise<T> {
  const client = clientState();
  const token = await getAccessToken(client);

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: {
        'Client-ID': client.clientId,
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'text/plain',
        Accept: 'application/json',
      },
      body: query,
      signal: AbortSignal.timeout(env.IGDB_HTTP_TIMEOUT_MS),
    });
  } catch {
    throw new BadGatewayError('IGDB API request failed');
  }

  if (res.status === 401) {
    // The token may have been revoked early — drop it so the next call re-auths.
    if (client.token?.value === token) client.token = undefined;
    throw new BadGatewayError('IGDB authentication failed');
  }
  if (!res.ok) {
    throw new BadGatewayError(`IGDB API error: ${res.status} ${res.statusText}`);
  }

  try {
    return (await res.json()) as T;
  } catch {
    throw new BadGatewayError('IGDB API returned an invalid response');
  }
}

/** IGDB image URLs are protocol-relative; make them absolute. */
export function rewriteIgdbImage(url: string | undefined): string | null {
  if (!url) return null;
  return url.startsWith('//') ? `https:${url}` : url;
}

/** Find the Steam App ID among a game's external IDs. */
export function findSteamAppId(game: IgdbGame): string | null {
  return (
    game.external_games?.find((g) => g.category === STEAM_EXTERNAL_CATEGORY)?.uid ?? null
  );
}

/** IGDB rates 0-100; normalize to the 0-5 scale used by RAWG. */
export function normalizeIgdbRating(rating: number | undefined): number | null {
  if (rating == null) return null;
  return Math.round((rating / 20) * 10) / 10;
}

function releaseDateFromTimestamp(timestamp: number | undefined): string | null {
  if (!timestamp) return null;
  return new Date(timestamp * 1000).toISOString().slice(0, 10);
}

/** Escape a query before embedding it in IGDB's `search "..."` syntax. */
function escapeIgdbSearch(query: string): string {
  return query.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function mapIgdbGame(game: IgdbGame): FinderGame {
  const steamAppId = findSteamAppId(game);
  return {
    externalId: String(game.id),
    igdbId: String(game.id),
    name: game.name ?? 'Unknown',
    description: game.summary ?? null,
    genres: game.genres?.map((g) => g.name) ?? [],
    platforms: game.platforms?.map((p) => p.name) ?? [],
    releaseDate: releaseDateFromTimestamp(game.first_release_date),
    rating: normalizeIgdbRating(game.rating),
    thumbnail: rewriteIgdbImage(game.cover?.url),
    provider: 'igdb',
    onSteam: steamAppId != null,
    steamAppId,
  };
}

export const igdbProvider = {
  name: 'igdb',
  get configured() {
    const { igdbClientId, igdbClientSecret } = getIntegrationSettings();
    return Boolean(igdbClientId && igdbClientSecret);
  },

  async search(query: string): Promise<FinderGame[]> {
    const data = await request<IgdbGame[]>(
      '/games',
      `fields ${SEARCH_FIELDS}; search "${escapeIgdbSearch(query)}"; limit 10;`,
    );
    return data.map(mapIgdbGame);
  },

  async getDetails(externalId: string): Promise<FinderGameDetails> {
    if (!/^\d+$/.test(externalId)) {
      throw new BadRequestError('IGDB ID must be numeric');
    }
    const data = await request<IgdbGame[]>(
      '/games',
      `fields ${DETAIL_FIELDS}; where id = ${externalId}; limit 1;`,
    );
    const game = data[0];
    if (!game) {
      throw new NotFoundError('IGDB game not found');
    }
    const steamAppId = findSteamAppId(game);
    return {
      ...mapIgdbGame(game),
      steamAppId,
      onSteam: steamAppId != null,
      screenshots: (game.screenshots ?? [])
        .map((s) => rewriteIgdbImage(s.url))
        .filter((url): url is string => url !== null),
    };
  },
};
