import { describe, expect, it } from 'bun:test';
import {
  MAX_MERGED_RESULTS,
  mergeAndRankFinderGames,
  mergeFinderGames,
  normalizeGameName,
  rankFinderGames,
} from './merge';
import type { FinderGame } from './types';

function game(overrides: Partial<FinderGame> = {}): FinderGame {
  return {
    externalId: '1',
    name: 'Game',
    description: null,
    genres: [],
    platforms: [],
    releaseDate: null,
    rating: null,
    thumbnail: null,
    provider: 'rawg',
    ...overrides,
  };
}

describe('normalizeGameName', () => {
  it('lowercases, strips punctuation, and drops a leading "the"', () => {
    expect(normalizeGameName('The Legend of Zelda: Ocarina of Time')).toBe(
      'legend of zelda ocarina of time',
    );
    expect(normalizeGameName('Half-Life 2')).toBe('half life 2');
  });

  it('treats an ampersand as "and"', () => {
    expect(normalizeGameName('Tom & Jerry')).toBe('tom and jerry');
  });

  it('strips diacritics after NFKD decomposition', () => {
    expect(normalizeGameName('Pokémon')).toBe('pokemon');
    expect(normalizeGameName('Café')).toBe('cafe');
    expect(normalizeGameName('Ångström')).toBe('angstrom');
  });

  it('drops a single leading "the" followed by a space', () => {
    expect(normalizeGameName('The Matrix')).toBe('matrix');
    expect(normalizeGameName('The The')).toBe('the');
    expect(normalizeGameName('Theatre')).toBe('theatre');
  });

  it('collapses whitespace and trims the result', () => {
    expect(normalizeGameName('  Multiple   Spaces  ')).toBe('multiple spaces');
  });

  it('returns an empty string for empty input', () => {
    expect(normalizeGameName('')).toBe('');
  });
});

describe('mergeFinderGames', () => {
  it('returns an empty array for empty input', () => {
    expect(mergeFinderGames([])).toEqual([]);
  });

  it('merges items that share a Steam App ID even when their names differ', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Counter-Strike',
      provider: 'rawg',
      rawgId: 'r1',
      steamAppId: '730',
      genres: ['Action'],
      platforms: ['PC'],
      releaseDate: '2010-01-01',
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Counter Strike',
      provider: 'igdb',
      igdbId: 'i1',
      steamAppId: '730',
      genres: ['Shooter'],
      platforms: ['Windows'],
      releaseDate: '2020-01-01',
    });

    const merged = mergeFinderGames([rawg, igdb]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.steamAppId).toBe('730');
    expect(merged[0]!.rawgId).toBe('r1');
    expect(merged[0]!.igdbId).toBe('i1');
    expect(merged[0]!.genres).toEqual(['Action', 'Shooter']);
    expect(merged[0]!.platforms).toEqual(['PC', 'Windows']);
  });

  it('merges items with the same normalized name when release dates are both missing', () => {
    const rawg = game({ externalId: 'r1', name: 'Hollow Knight', provider: 'rawg', rawgId: 'r1' });
    const igdb = game({
      externalId: 'i1',
      name: 'The Hollow Knight',
      provider: 'igdb',
      igdbId: 'i1',
    });

    const merged = mergeFinderGames([rawg, igdb]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.rawgId).toBe('r1');
    expect(merged[0]!.igdbId).toBe('i1');
  });

  it('merges items with the same normalized name when release dates are equal', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Hollow Knight',
      provider: 'rawg',
      rawgId: 'r1',
      releaseDate: '2017-02-24',
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Hollow Knight',
      provider: 'igdb',
      igdbId: 'i1',
      releaseDate: '2017-02-24',
    });

    expect(mergeFinderGames([rawg, igdb])).toHaveLength(1);
  });

  it('merges items with the same normalized name when one release date is missing', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Hollow Knight',
      provider: 'rawg',
      rawgId: 'r1',
      releaseDate: null,
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Hollow Knight',
      provider: 'igdb',
      igdbId: 'i1',
      releaseDate: '2017-02-24',
    });

    const merged = mergeFinderGames([rawg, igdb]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.releaseDate).toBe('2017-02-24');
  });

  it('does not merge items with the same normalized name but conflicting release dates', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Hollow Knight',
      provider: 'rawg',
      rawgId: 'r1',
      releaseDate: '2017-02-24',
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Hollow Knight',
      provider: 'igdb',
      igdbId: 'i1',
      releaseDate: '2018-01-01',
    });

    const merged = mergeFinderGames([rawg, igdb]);

    expect(merged).toHaveLength(2);
    expect(merged.map((item) => item.provider)).toEqual(['rawg', 'igdb']);
  });

  it('does not merge items with different names', () => {
    const rawg = game({ externalId: 'r1', name: 'Hollow Knight', provider: 'rawg', rawgId: 'r1' });
    const igdb = game({ externalId: 'i1', name: 'Silksong', provider: 'igdb', igdbId: 'i1' });

    expect(mergeFinderGames([rawg, igdb])).toHaveLength(2);
  });

  it('keeps separate entries for a repeated title with distinct dates and merges compatible repeats', () => {
    const first = game({
      externalId: 'r1',
      name: 'Hollow Knight',
      provider: 'rawg',
      rawgId: 'r1',
      releaseDate: '2017-02-24',
    });
    const second = game({
      externalId: 'r2',
      name: 'Hollow Knight',
      provider: 'rawg',
      rawgId: 'r2',
      releaseDate: '2018-01-01',
    });
    const third = game({
      externalId: 'i1',
      name: 'Hollow Knight',
      provider: 'igdb',
      igdbId: 'i1',
      releaseDate: '2018-01-01',
    });

    const merged = mergeFinderGames([first, second, third]);

    expect(merged).toHaveLength(2);
    expect(merged[0]!.releaseDate).toBe('2017-02-24');
    expect(merged[1]!.releaseDate).toBe('2018-01-01');
    expect(merged[1]!.igdbId).toBe('i1');
  });

  it('dedupes genres while preserving first-seen order', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Same Game',
      provider: 'rawg',
      rawgId: 'r1',
      steamAppId: '1',
      genres: ['Action', 'RPG'],
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Same Game',
      provider: 'igdb',
      igdbId: 'i1',
      steamAppId: '1',
      genres: ['RPG', 'Adventure'],
    });

    const merged = mergeFinderGames([rawg, igdb]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.genres).toEqual(['Action', 'RPG', 'Adventure']);
  });

  it('coalesces missing fields from the lower-priority provider', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Same Game',
      provider: 'rawg',
      rawgId: 'r1',
      steamAppId: '1',
      description: null,
      thumbnail: null,
      releaseDate: null,
      rating: null,
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Same Game',
      provider: 'igdb',
      igdbId: 'i1',
      steamAppId: '1',
      description: 'igdb description',
      thumbnail: 'https://images.igdb.com/thumb.jpg',
      releaseDate: '2020-01-01',
      rating: 4.2,
    });

    const merged = mergeFinderGames([rawg, igdb]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.description).toBe('igdb description');
    expect(merged[0]!.thumbnail).toBe('https://images.igdb.com/thumb.jpg');
    expect(merged[0]!.releaseDate).toBe('2020-01-01');
    expect(merged[0]!.rating).toBe(4.2);
  });

  it('keeps the higher-priority provider values when both providers have data', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Same Game',
      provider: 'rawg',
      rawgId: 'r1',
      steamAppId: '1',
      description: 'rawg description',
      thumbnail: 'https://rawg.io/thumb.jpg',
      releaseDate: '2017-01-01',
      rating: 4.5,
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Same Game',
      provider: 'igdb',
      igdbId: 'i1',
      steamAppId: '1',
      description: 'igdb description',
      thumbnail: 'https://images.igdb.com/thumb.jpg',
      releaseDate: '2018-01-01',
      rating: 3.5,
    });

    const merged = mergeFinderGames([rawg, igdb]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.provider).toBe('rawg');
    expect(merged[0]!.description).toBe('rawg description');
    expect(merged[0]!.thumbnail).toBe('https://rawg.io/thumb.jpg');
    expect(merged[0]!.releaseDate).toBe('2017-01-01');
    expect(merged[0]!.rating).toBe(4.5);
  });

  it('prefers the higher-priority provider regardless of insertion order', () => {
    const igdb = game({
      externalId: 'i1',
      name: 'IGDB Name',
      provider: 'igdb',
      igdbId: 'i1',
      steamAppId: '1',
      description: 'igdb description',
      rating: 3.5,
    });
    const rawg = game({
      externalId: 'r1',
      name: 'RAWG Name',
      provider: 'rawg',
      rawgId: 'r1',
      steamAppId: '1',
      description: 'rawg description',
      rating: 4.5,
    });

    const merged = mergeFinderGames([igdb, rawg]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.provider).toBe('rawg');
    expect(merged[0]!.name).toBe('RAWG Name');
    expect(merged[0]!.description).toBe('rawg description');
    expect(merged[0]!.rating).toBe(4.5);
    expect(merged[0]!.rawgId).toBe('r1');
    expect(merged[0]!.igdbId).toBe('i1');
  });

  it('adopts the Steam App ID from the secondary item when the primary lacks one', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Hollow Knight',
      provider: 'rawg',
      rawgId: 'r1',
      steamAppId: null,
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Hollow Knight',
      provider: 'igdb',
      igdbId: 'i1',
      steamAppId: '730',
    });

    const merged = mergeFinderGames([rawg, igdb]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.steamAppId).toBe('730');
  });

  it('ORs onSteam across providers', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Same Game',
      provider: 'rawg',
      rawgId: 'r1',
      steamAppId: '1',
      onSteam: false,
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Same Game',
      provider: 'igdb',
      igdbId: 'i1',
      steamAppId: '1',
      onSteam: true,
    });

    const merged = mergeFinderGames([rawg, igdb]);

    expect(merged).toHaveLength(1);
    expect(merged[0]!.onSteam).toBe(true);
  });

  it('does not mutate the input array or its items', () => {
    const rawg = game({
      externalId: 'r1',
      name: 'Same Game',
      provider: 'rawg',
      rawgId: 'r1',
      steamAppId: '1',
      genres: ['Action'],
    });
    const igdb = game({
      externalId: 'i1',
      name: 'Same Game',
      provider: 'igdb',
      igdbId: 'i1',
      steamAppId: '1',
      genres: ['RPG'],
    });
    const items = [rawg, igdb];
    const snapshot = items.map((item) => ({ ...item }));

    mergeFinderGames(items);

    expect(items).toEqual(snapshot);
  });
});

describe('rankFinderGames', () => {
  it('ranks exact matches before prefix matches, substrings, and the rest', () => {
    const items = [
      game({ name: 'Mario', provider: 'rawg' }),
      game({ name: 'The Legend of Zelda', provider: 'rawg' }),
      game({ name: 'Zelda II', provider: 'rawg' }),
      game({ name: 'Zelda', provider: 'rawg' }),
    ];

    const ranked = rankFinderGames(items, 'Zelda');

    expect(ranked.map((item) => item.name)).toEqual([
      'Zelda',
      'Zelda II',
      'The Legend of Zelda',
      'Mario',
    ]);
  });

  it('sorts RAWG ahead of IGDB within the same relevance tier', () => {
    const items = [
      game({ name: 'Quest', provider: 'igdb' }),
      game({ name: 'Quest', provider: 'rawg' }),
    ];

    const ranked = rankFinderGames(items, 'other');

    expect(ranked.map((item) => item.provider)).toEqual(['rawg', 'igdb']);
  });

  it('sorts by rating descending within the same provider', () => {
    const items = [
      game({ name: 'Alpha', provider: 'rawg', rating: 3 }),
      game({ name: 'Beta', provider: 'rawg', rating: 5 }),
      game({ name: 'Gamma', provider: 'rawg', rating: null }),
    ];

    const ranked = rankFinderGames(items, 'none');

    expect(ranked.map((item) => item.name)).toEqual(['Beta', 'Alpha', 'Gamma']);
  });

  it('sorts alphabetically when relevance, provider, and rating are equal', () => {
    const items = [
      game({ name: 'Zebra', provider: 'rawg', rating: 4 }),
      game({ name: 'Apple', provider: 'rawg', rating: 4 }),
      game({ name: 'Mango', provider: 'rawg', rating: 4 }),
    ];

    const ranked = rankFinderGames(items, 'none');

    expect(ranked.map((item) => item.name)).toEqual(['Apple', 'Mango', 'Zebra']);
  });

  it('treats every non-empty name as a prefix match for an empty query', () => {
    const items = [
      game({ name: 'Beta', provider: 'igdb' }),
      game({ name: 'Alpha', provider: 'rawg' }),
    ];

    const ranked = rankFinderGames(items, '');

    expect(ranked.map((item) => item.provider)).toEqual(['rawg', 'igdb']);
  });

  it('does not mutate the input array', () => {
    const items = [
      game({ name: 'Beta', provider: 'rawg' }),
      game({ name: 'Alpha', provider: 'rawg' }),
    ];
    const snapshot = items.map((item) => item.name);

    rankFinderGames(items, 'none');

    expect(items.map((item) => item.name)).toEqual(snapshot);
  });
});

describe('mergeAndRankFinderGames', () => {
  it('caps the result at MAX_MERGED_RESULTS by default', () => {
    expect(MAX_MERGED_RESULTS).toBe(10);

    const items: FinderGame[] = [];
    for (let i = 0; i < 12; i++) {
      items.push(game({ externalId: `r${i}`, name: `Game ${i}`, provider: 'rawg', rawgId: `r${i}` }));
    }
    items.push(game({ externalId: 'igdb-0', name: 'Game 0', provider: 'igdb', igdbId: 'igdb-0' }));

    const result = mergeAndRankFinderGames(items, 'Game');

    expect(result).toHaveLength(10);
  });

  it('honours a custom limit', () => {
    const items: FinderGame[] = [];
    for (let i = 0; i < 12; i++) {
      items.push(game({ externalId: `r${i}`, name: `Game ${i}`, provider: 'rawg', rawgId: `r${i}` }));
    }

    expect(mergeAndRankFinderGames(items, 'Game', 3)).toHaveLength(3);
  });

  it('returns an empty array for empty input', () => {
    expect(mergeAndRankFinderGames([], 'anything')).toEqual([]);
  });

  it('returns an empty array when the limit is zero', () => {
    expect(mergeAndRankFinderGames([game({ name: 'Solo' })], 'solo', 0)).toEqual([]);
  });

  it('ranks the best name match first', () => {
    const result = mergeAndRankFinderGames(
      [
        game({ name: 'The Legend of Zelda', provider: 'rawg' }),
        game({ name: 'Zelda', provider: 'igdb' }),
      ],
      'Zelda',
    );

    expect(result[0]!.name).toBe('Zelda');
  });
});
