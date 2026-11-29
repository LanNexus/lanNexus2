import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  BadRequestError,
  BadGatewayError,
  InternalError,
  NotFoundError,
} from '../../../../shared/errors';

// Run against a separate in-memory database because these tests change the
// installed integration credentials and stub outbound fetch calls.
if (process.env.IGDB_PROVIDER_TEST_CHILD !== '1') {
  it('runs the IGDB provider contracts against isolated integration settings', async () => {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, IGDB_PROVIDER_TEST_CHILD: '1', DATABASE_PATH: ':memory:' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
  });
} else {

const { updateIntegrations } = await import('@/modules/integrations/integrations.service');
const credentials = { igdbClientId: 'test-client-id', igdbClientSecret: 'test-client-secret' };

const {
  igdbProvider,
  mapIgdbGame,
  rewriteIgdbImage,
  findSteamAppId,
  normalizeIgdbRating,
} = await import('./igdb');

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('Expected the promise to reject, but it resolved');
}

describe('rewriteIgdbImage', () => {
  it('turns protocol-relative URLs into https URLs', () => {
    expect(rewriteIgdbImage('//images.igdb.com/igdb/image/upload/t_thumb/x.jpg')).toBe(
      'https://images.igdb.com/igdb/image/upload/t_thumb/x.jpg',
    );
  });

  it('leaves absolute URLs unchanged', () => {
    expect(rewriteIgdbImage('https://images.igdb.com/x.jpg')).toBe(
      'https://images.igdb.com/x.jpg',
    );
    expect(rewriteIgdbImage('http://images.igdb.com/x.jpg')).toBe(
      'http://images.igdb.com/x.jpg',
    );
  });

  it('returns null for missing or empty values', () => {
    expect(rewriteIgdbImage(undefined)).toBeNull();
    expect(rewriteIgdbImage('')).toBeNull();
    expect(rewriteIgdbImage(null as unknown as undefined)).toBeNull();
  });
});

describe('findSteamAppId', () => {
  it('returns the uid of the Steam external game entry', () => {
    expect(findSteamAppId({ id: 1, external_games: [{ category: 1, uid: '730' }] })).toBe('730');
  });

  it('ignores non-Steam external game entries', () => {
    expect(findSteamAppId({ id: 1, external_games: [{ category: 2, uid: 'gog-1' }] })).toBeNull();
  });

  it('returns null when external_games is missing or empty', () => {
    expect(findSteamAppId({ id: 1 })).toBeNull();
    expect(findSteamAppId({ id: 1, external_games: [] })).toBeNull();
  });

  it('picks the Steam entry when several providers are listed', () => {
    expect(
      findSteamAppId({
        id: 1,
        external_games: [
          { category: 2, uid: 'gog-1' },
          { category: 1, uid: '730' },
        ],
      }),
    ).toBe('730');
  });
});

describe('normalizeIgdbRating', () => {
  it('scales 0-100 ratings onto the 0-5 scale', () => {
    expect(normalizeIgdbRating(80)).toBe(4);
    expect(normalizeIgdbRating(75)).toBe(3.8);
    expect(normalizeIgdbRating(100)).toBe(5);
    expect(normalizeIgdbRating(50)).toBe(2.5);
    expect(normalizeIgdbRating(0)).toBe(0);
  });

  it('rounds to one decimal place', () => {
    expect(normalizeIgdbRating(85)).toBe(4.3);
    expect(normalizeIgdbRating(65)).toBe(3.3);
  });

  it('returns null for missing ratings', () => {
    expect(normalizeIgdbRating(undefined)).toBeNull();
    expect(normalizeIgdbRating(null as unknown as undefined)).toBeNull();
  });
});

describe('mapIgdbGame', () => {
  it('maps every field onto a FinderGame', () => {
    const mapped = mapIgdbGame({
      id: 42,
      name: 'The Legend of Zelda',
      summary: 'An adventure game',
      genres: [{ name: 'Adventure' }, { name: 'RPG' }],
      platforms: [{ name: 'SNES' }],
      first_release_date: 946684800,
      cover: { url: '//images.igdb.com/cover.jpg' },
      rating: 80,
      external_games: [{ category: 1, uid: '730' }],
    });

    expect(mapped).toEqual({
      externalId: '42',
      igdbId: '42',
      name: 'The Legend of Zelda',
      description: 'An adventure game',
      genres: ['Adventure', 'RPG'],
      platforms: ['SNES'],
      releaseDate: '2000-01-01',
      rating: 4,
      thumbnail: 'https://images.igdb.com/cover.jpg',
      provider: 'igdb',
      onSteam: true,
      steamAppId: '730',
    });
  });

  it('falls back to Unknown when the name is missing', () => {
    expect(mapIgdbGame({ id: 7 }).name).toBe('Unknown');
  });

  it('defaults optional collections and fields to empty values', () => {
    const mapped = mapIgdbGame({ id: 7 });

    expect(mapped.externalId).toBe('7');
    expect(mapped.igdbId).toBe('7');
    expect(mapped.description).toBeNull();
    expect(mapped.genres).toEqual([]);
    expect(mapped.platforms).toEqual([]);
    expect(mapped.releaseDate).toBeNull();
    expect(mapped.rating).toBeNull();
    expect(mapped.thumbnail).toBeNull();
    expect(mapped.onSteam).toBe(false);
    expect(mapped.steamAppId).toBeNull();
  });

  it('converts the first release timestamp to a YYYY-MM-DD date', () => {
    expect(mapIgdbGame({ id: 1, first_release_date: 0 }).releaseDate).toBeNull();
    expect(mapIgdbGame({ id: 1, first_release_date: 1234567890 }).releaseDate).toBe(
      '2009-02-13',
    );
  });

  it('detects Steam availability from external game ids', () => {
    const mapped = mapIgdbGame({
      id: 1,
      external_games: [
        { category: 2, uid: 'gog-1' },
        { category: 1, uid: '730' },
      ],
    });

    expect(mapped.onSteam).toBe(true);
    expect(mapped.steamAppId).toBe('730');
  });
});

describe('igdbProvider', () => {
  const realFetch = globalThis.fetch;
  let fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  let handler: (url: string, init?: RequestInit) => Response | Promise<Response>;

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  function tokenResponse(): Response {
    return jsonResponse({ access_token: 'test-token', expires_in: 7200 });
  }

  function gamesResponse(games: unknown[]): Response {
    return jsonResponse(games);
  }

  beforeEach(() => {
    updateIntegrations(credentials);
    fetchCalls = [];
    handler = () => gamesResponse([]);

    const stub = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url =
        input instanceof Request ? input.url : input instanceof URL ? input.toString() : input;
      fetchCalls.push({ url, init });
      return Promise.resolve(handler(url, init));
    };

    globalThis.fetch = stub as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('reports its name', () => {
    expect(igdbProvider.name).toBe('igdb');
  });

  it('is configured when both credentials are present', () => {
    expect(igdbProvider.configured).toBe(true);
  });

  it('is not configured when a credential is missing', () => {
    updateIntegrations({ igdbClientSecret: null });
    expect(igdbProvider.configured).toBe(false);
  });

  it('throws InternalError when searching without credentials', async () => {
    updateIntegrations({ igdbClientId: null });
    const error = await catchError(igdbProvider.search('zelda'));
    expect(error).toBeInstanceOf(InternalError);
    expect(fetchCalls).toHaveLength(0);
  });

  it('requests a Twitch token once and reuses it for later searches', async () => {
    // Force any previously cached token to be discarded through a 401.
    handler = (url) =>
      url.includes('id.twitch.tv')
        ? tokenResponse()
        : new Response('Unauthorized', { status: 401 });
    const warmupError = await catchError(igdbProvider.search('warmup'));
    expect(warmupError).toBeInstanceOf(BadGatewayError);

    fetchCalls = [];
    handler = (url) =>
      url.includes('id.twitch.tv') ? tokenResponse() : gamesResponse([]);

    await igdbProvider.search('zelda');
    await igdbProvider.search('mario');

    const tokenCalls = fetchCalls.filter((call) => call.url.includes('id.twitch.tv'));
    expect(tokenCalls).toHaveLength(1);
    expect(fetchCalls).toHaveLength(3);
  });

  it('fetches a fresh token immediately after credentials rotate', async () => {
    handler = url => url.includes('id.twitch.tv')
      ? jsonResponse({ access_token: new URL(url).searchParams.get('client_secret'), expires_in: 7200 })
      : gamesResponse([]);
    await igdbProvider.search('first');
    updateIntegrations({ igdbClientId: 'rotated-client', igdbClientSecret: 'rotated-secret' });
    fetchCalls = [];
    await igdbProvider.search('second');
    expect(fetchCalls).toHaveLength(2);
    expect(new URL(fetchCalls[0]!.url).searchParams.get('client_id')).toBe('rotated-client');
    expect(fetchCalls[1]!.init?.headers).toMatchObject({
      'Client-ID': 'rotated-client',
      Authorization: 'Bearer rotated-secret',
    });
  });

  it('sends the search query with Client-ID and Bearer authorization headers', async () => {
    handler = (url) =>
      url.includes('id.twitch.tv') ? tokenResponse() : gamesResponse([]);

    const results = await igdbProvider.search('zelda');

    expect(results).toEqual([]);
    const searchCall = fetchCalls.find((call) => call.url === 'https://api.igdb.com/v4/games');
    expect(searchCall).toBeDefined();
    expect(searchCall!.init?.method).toBe('POST');

    const headers = searchCall!.init?.headers as Record<string, string>;
    expect(headers['Client-ID']).toBe('test-client-id');
    expect(headers['Authorization']).toBe('Bearer test-token');
    expect(String(searchCall!.init?.body)).toContain('search "zelda";');
    expect(String(searchCall!.init?.body)).toContain('limit 10;');
  });

  it('escapes quotes and backslashes in the search query', async () => {
    handler = (url) =>
      url.includes('id.twitch.tv') ? tokenResponse() : gamesResponse([]);

    await igdbProvider.search('a "quote" \\ backslash');

    const searchCall = fetchCalls.find((call) => call.url === 'https://api.igdb.com/v4/games');
    expect(String(searchCall!.init?.body)).toContain(
      'search "a \\"quote\\" \\\\ backslash";',
    );
  });

  it('maps search results returned by the API', async () => {
    handler = (url) =>
      url.includes('id.twitch.tv')
        ? tokenResponse()
        : gamesResponse([
            {
              id: 42,
              name: 'Zelda',
              summary: 'An adventure',
              genres: [{ name: 'Adventure' }],
              platforms: [{ name: 'SNES' }],
              first_release_date: 946684800,
              cover: { url: '//images.igdb.com/cover.jpg' },
              rating: 80,
              external_games: [{ category: 1, uid: '730' }],
            },
          ]);

    const [mapped] = await igdbProvider.search('zelda');

    expect(mapped).toMatchObject({
      externalId: '42',
      igdbId: '42',
      name: 'Zelda',
      description: 'An adventure',
      genres: ['Adventure'],
      platforms: ['SNES'],
      releaseDate: '2000-01-01',
      rating: 4,
      thumbnail: 'https://images.igdb.com/cover.jpg',
      provider: 'igdb',
      onSteam: true,
      steamAppId: '730',
    });
  });

  it('clears the cached token and throws BadGatewayError on 401', async () => {
    // Prime the cache with a successful search.
    handler = (url) =>
      url.includes('id.twitch.tv') ? tokenResponse() : gamesResponse([]);
    await igdbProvider.search('prime');

    // Serve 401s. The cached token must be used without re-authenticating.
    fetchCalls = [];
    handler = (url) =>
      url.includes('id.twitch.tv')
        ? tokenResponse()
        : new Response('Unauthorized', { status: 401 });

    const firstError = await catchError(igdbProvider.search('zelda'));
    expect(firstError).toBeInstanceOf(BadGatewayError);
    expect(fetchCalls.filter((call) => call.url.includes('id.twitch.tv'))).toHaveLength(0);

    // The cache was cleared, so the next attempt re-authenticates.
    const secondError = await catchError(igdbProvider.search('zelda'));
    expect(secondError).toBeInstanceOf(BadGatewayError);
    expect(fetchCalls.filter((call) => call.url.includes('id.twitch.tv'))).toHaveLength(1);
  });

  it('throws BadGatewayError when the upstream returns a non-OK status', async () => {
    handler = (url) =>
      url.includes('id.twitch.tv')
        ? tokenResponse()
        : new Response('Server Error', { status: 500 });

    const error = await catchError(igdbProvider.search('zelda'));
    expect(error).toBeInstanceOf(BadGatewayError);
  });

  it('fetches details with a where clause and maps screenshots', async () => {
    handler = (url) =>
      url.includes('id.twitch.tv')
        ? tokenResponse()
        : gamesResponse([
            {
              id: 123,
              name: 'Portal',
              summary: 'Puzzle game',
              genres: [{ name: 'Puzzle' }],
              platforms: [{ name: 'PC' }],
              first_release_date: 1190000000,
              cover: { url: '//images.igdb.com/portal.jpg' },
              rating: 90,
              external_games: [{ category: 2, uid: 'gog-1' }],
              screenshots: [
                { url: '//images.igdb.com/s1.jpg' },
                { url: 'https://images.igdb.com/s2.jpg' },
                { url: '' },
              ],
            },
          ]);

    const details = await igdbProvider.getDetails('123');

    const call = fetchCalls.find((c) => c.url === 'https://api.igdb.com/v4/games');
    expect(String(call!.init?.body)).toContain('where id = 123;');
    expect(details.screenshots).toEqual([
      'https://images.igdb.com/s1.jpg',
      'https://images.igdb.com/s2.jpg',
    ]);
    expect(details.steamAppId).toBeNull();
    expect(details.onSteam).toBe(false);
    expect(details.externalId).toBe('123');
  });

  it('throws NotFoundError when the details query returns no games', async () => {
    handler = (url) =>
      url.includes('id.twitch.tv') ? tokenResponse() : gamesResponse([]);

    const error = await catchError(igdbProvider.getDetails('999'));
    expect(error).toBeInstanceOf(NotFoundError);
  });

  it('rejects non-numeric external ids with BadRequestError before calling the API', async () => {
    const error = await catchError(igdbProvider.getDetails('abc'));

    expect(error).toBeInstanceOf(BadRequestError);
    expect(fetchCalls).toHaveLength(0);
  });
});
}
