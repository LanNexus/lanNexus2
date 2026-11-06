/**
 * Steam Store API provider — game search by name.
 *
 * Uses the public Steam Store search endpoint (no API key needed):
 *   https://store.steampowered.com/api/storesearch/?term={query}&l=en&cc=US
 *
 * Returns: Steam App ID, name, metascore, platforms, capsule image.
 */

import { env } from '../../../../config';
import type { FinderGame } from '../types';

const STEAM_SEARCH_URL = 'https://store.steampowered.com/api/storesearch/';

interface SteamSearchItem {
  id: number;
  name: string;
  metascore?: string;
  tiny_image?: string;
  platforms?: {
    windows?: boolean;
    mac?: boolean;
    linux?: boolean;
  };
}

interface SteamSearchResponse {
  total: number;
  items: SteamSearchItem[];
}

export interface SteamMatch {
  id: string;
  name: string;
  metascore: string | null;
  image: string | null;
  platforms: string[];
}

export async function searchSteamStore(term: string): Promise<SteamMatch[]> {
  const url = `${STEAM_SEARCH_URL}?term=${encodeURIComponent(term)}&l=en&cc=US`;

  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(env.FINDER_HTTP_TIMEOUT_MS) });
  } catch {
    return [];
  }
  if (!res.ok) return [];

  let data: SteamSearchResponse;
  try {
    data = (await res.json()) as SteamSearchResponse;
  } catch {
    return [];
  }
  if (!data.items?.length) return [];

  return data.items.map((item) => ({
    id: String(item.id),
    name: item.name,
    metascore: item.metascore ?? null,
    image: item.tiny_image ?? null,
    platforms: Object.entries(item.platforms ?? {})
      .filter(([, v]) => v)
      .map(([k]) => k),
  }));
}
