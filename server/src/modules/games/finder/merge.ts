/**
 * Merging and ranking for multi-provider finder results.
 *
 * Search results from RAWG and IGDB are combined into a single list.
 * Items are matched by Steam App ID first, then by normalized name.
 * These are pure functions (no I/O) so they can be unit tested directly.
 */

import type { FinderGame } from './types';

/** Maximum number of merged results returned to the client. */
export const MAX_MERGED_RESULTS = 10;

/** Providers in priority order when two results are merged. */
const PROVIDER_PRIORITY: Record<string, number> = {
  rawg: 0,
  igdb: 1,
};

/**
 * Normalize a game title for comparison: lowercase, strip diacritics,
 * treat "&" as "and", collapse punctuation, and drop a leading "the".
 */
export function normalizeGameName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

function union(lists: string[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const value of list) {
      if (!seen.has(value)) {
        seen.add(value);
        out.push(value);
      }
    }
  }
  return out;
}

/** Merge `secondary` into `primary`, keeping the higher-priority provider's data. */
function mergePair(primary: FinderGame, secondary: FinderGame): FinderGame {
  return {
    ...primary,
    name: primary.name || secondary.name,
    description: primary.description ?? secondary.description ?? null,
    genres: union([primary.genres, secondary.genres]),
    platforms: union([primary.platforms, secondary.platforms]),
    releaseDate: primary.releaseDate ?? secondary.releaseDate ?? null,
    rating: primary.rating ?? secondary.rating ?? null,
    thumbnail: primary.thumbnail ?? secondary.thumbnail ?? null,
    steamAppId: primary.steamAppId ?? secondary.steamAppId ?? null,
    rawgId: primary.rawgId ?? secondary.rawgId,
    igdbId: primary.igdbId ?? secondary.igdbId,
    onSteam: Boolean(primary.onSteam || secondary.onSteam),
  };
}

/**
 * Merge duplicate games coming from different providers.
 *
 * Matching is done by Steam App ID first, then by normalized name. A name
 * match is only accepted when release dates are compatible (both missing or
 * equal) so distinct games that share a title are not collapsed.
 */
export function mergeFinderGames(items: FinderGame[]): FinderGame[] {
  const merged: FinderGame[] = [];
  const byName = new Map<string, number[]>();
  const bySteam = new Map<string, number>();

  const match = (item: FinderGame): number => {
    if (item.steamAppId && bySteam.has(item.steamAppId)) {
      return bySteam.get(item.steamAppId)!;
    }
    const name = normalizeGameName(item.name);
    const candidates = byName.get(name);
    if (candidates) {
      for (const index of candidates) {
        const existing = merged[index]!;
        const releaseCompatible =
          !item.releaseDate ||
          !existing.releaseDate ||
          item.releaseDate === existing.releaseDate;
        if (releaseCompatible) return index;
      }
    }
    return -1;
  };

  const index = (item: FinderGame, index: number) => {
    const name = normalizeGameName(item.name);
    const candidates = byName.get(name) ?? [];
    if (!candidates.includes(index)) candidates.push(index);
    byName.set(name, candidates);
    if (item.steamAppId) bySteam.set(item.steamAppId, index);
  };

  for (const item of items) {
    const existingIndex = match(item);
    if (existingIndex === -1) {
      merged.push({ ...item });
      index(item, merged.length - 1);
      continue;
    }

    const existing = merged[existingIndex]!;
    const primary =
      (PROVIDER_PRIORITY[existing.provider] ?? 99) <=
      (PROVIDER_PRIORITY[item.provider] ?? 99)
        ? existing
        : item;
    merged[existingIndex] = mergePair(primary, primary === existing ? item : existing);
    // Re-index both the merged item and the displaced original name/id.
    index(merged[existingIndex]!, existingIndex);
    index(existing, existingIndex);
  }

  return merged;
}

function nameTier(name: string, query: string): number {
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  return 3;
}

/**
 * Rank merged results: name relevance first, then provider priority,
 * then rating, then alphabetical.
 */
export function rankFinderGames(items: FinderGame[], query: string): FinderGame[] {
  const normalizedQuery = normalizeGameName(query);
  return [...items].sort((a, b) => {
    const tier =
      nameTier(normalizeGameName(a.name), normalizedQuery) -
      nameTier(normalizeGameName(b.name), normalizedQuery);
    if (tier !== 0) return tier;

    const provider =
      (PROVIDER_PRIORITY[a.provider] ?? 99) - (PROVIDER_PRIORITY[b.provider] ?? 99);
    if (provider !== 0) return provider;

    const rating = (b.rating ?? -1) - (a.rating ?? -1);
    if (rating !== 0) return rating;

    return a.name.localeCompare(b.name);
  });
}

/** Merge, rank, and cap finder results. */
export function mergeAndRankFinderGames(
  items: FinderGame[],
  query: string,
  limit: number = MAX_MERGED_RESULTS,
): FinderGame[] {
  return rankFinderGames(mergeFinderGames(items), query).slice(0, limit);
}
