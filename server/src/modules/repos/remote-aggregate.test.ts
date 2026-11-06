import { afterAll, beforeAll, beforeEach, describe, expect, it, setSystemTime } from 'bun:test';
import type { Repo } from '../../db/schema';
import {
  AGGREGATE_CONCURRENCY,
  AGGREGATE_DEADLINE_MS,
  AGGREGATE_MAX_PAGES_PER_REPO,
  AGGREGATE_MAX_TOTAL_GAMES,
  AGGREGATE_PER_PAGE,
  fetchAllRemoteGames,
} from './remote-aggregate';
import type { AggregateFetchOptions } from './remote-aggregate';

type Handler = (url: URL) => Response | Promise<Response>;

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;
let handler: Handler = () => jsonResponse({ items: [], meta: { total: 0 } });

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      return handler(new URL(req.url));
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

beforeEach(() => {
  handler = () => jsonResponse({ items: [], meta: { total: 0 } });
  setSystemTime();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeRepo(id: number, name: string, repoBaseUrl: string): Repo {
  return {
    id,
    name,
    baseUrl: repoBaseUrl,
    authToken: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function pageOf(prefix: string, page: number, count = AGGREGATE_PER_PAGE) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${page}-${i}`,
    name: `Game ${prefix} ${page} ${i}`,
  }));
}

function queryParam(url: URL, key: string): string | null {
  return url.searchParams.get(key);
}

const defaultOpts: AggregateFetchOptions = {
  timeoutMs: 2000,
  denyPrivate: false,
  apiPrefix: '/api/v1',
};

describe('fetchAllRemoteGames', () => {
  it('returns an empty result when there are no repositories', async () => {
    const result = await fetchAllRemoteGames([], defaultOpts);

    expect(result).toEqual({ items: [], statuses: [], truncated: false });
  });

  it('returns a single page with repo metadata and rewritten image URLs', async () => {
    const repo = makeRepo(1, 'Main', baseUrl);
    handler = () =>
      jsonResponse({
        items: [
          {
            id: 'game-1',
            name: 'Game One',
            icon: `${baseUrl}/games/game-1/images/icon.png`,
          },
          {
            id: 'game-2',
            name: 'Game Two',
            logo: `${baseUrl}/games/game-2/images/logo.jpg`,
          },
        ],
        meta: { total: 2 },
      });

    const result = await fetchAllRemoteGames([repo], defaultOpts);

    expect(result.truncated).toBe(false);
    expect(result.statuses).toEqual([
      { repoId: 1, name: 'Main', ok: true, count: 2, truncated: false },
    ]);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({
      id: 'game-1',
      name: 'Game One',
      repoId: 1,
      repoName: 'Main',
      icon: '/api/v1/repos/1/games/game-1/images/icon.png',
    });
    expect(result.items[1]).toMatchObject({
      id: 'game-2',
      name: 'Game Two',
      repoId: 1,
      repoName: 'Main',
      logo: '/api/v1/repos/1/games/game-2/images/logo.jpg',
    });
  });

  it('requests page 1 with the aggregate page size and forwards filters', async () => {
    const repo = makeRepo(2, 'Filtered', baseUrl);

    const seen: URL[] = [];
    handler = (url) => {
      seen.push(url);
      return jsonResponse({ items: [], meta: { total: 0 } });
    };

    await fetchAllRemoteGames([repo], {
      ...defaultOpts,
      search: 'rpg',
      type: 'fps',
      status: 'Published',
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]!.pathname).toBe('/games');
    expect(queryParam(seen[0]!, 'search')).toBe('rpg');
    expect(queryParam(seen[0]!, 'type')).toBe('fps');
    expect(queryParam(seen[0]!, 'status')).toBe('Published');
    expect(queryParam(seen[0]!, 'page')).toBe('1');
    expect(queryParam(seen[0]!, 'perPage')).toBe(String(AGGREGATE_PER_PAGE));
  });

  it('pages through a repo until meta.total is reached', async () => {
    const repo = makeRepo(3, 'Paged', baseUrl);
    const first = pageOf('p', 1);
    const second = pageOf('p', 2, 50);
    const seen: string[] = [];
    handler = (url) => {
      const page = queryParam(url, 'page');
      seen.push(page ?? '');
      if (page === '1') {
        return jsonResponse({ items: first, meta: { total: 150 } });
      }
      return jsonResponse({ items: second, meta: { total: 150 } });
    };

    const result = await fetchAllRemoteGames([repo], defaultOpts);

    expect(result.items).toHaveLength(150);
    expect(result.items.map((item) => item.id)).toEqual(
      [...first, ...second].map((item) => item.id),
    );
    expect(seen).toEqual(['1', '2']);
    expect(result.statuses[0]).toMatchObject({ repoId: 3, ok: true, count: 150 });
  });

  it('stops paging when a page comes back empty even if meta.total is larger', async () => {
    const repo = makeRepo(4, 'Empty', baseUrl);
    let calls = 0;
    handler = (url) => {
      calls++;
      if (queryParam(url, 'page') === '1') {
        return jsonResponse({ items: [{ id: 'only', name: 'Only' }], meta: { total: 500 } });
      }
      return jsonResponse({ items: [], meta: { total: 500 } });
    };

    const result = await fetchAllRemoteGames([repo], defaultOpts);

    expect(result.items).toHaveLength(1);
    expect(calls).toBe(2);
    expect(result.statuses[0]).toMatchObject({ ok: true, count: 1, truncated: false });
  });

  it('marks an unreachable repo as failed without failing the others', async () => {
    const deadServer = Bun.serve({ port: 0, fetch: () => new Response('x') });
    const deadUrl = `http://127.0.0.1:${deadServer.port}`;
    deadServer.stop(true);

    const dead = makeRepo(5, 'Dead', deadUrl);
    const live = makeRepo(6, 'Live', baseUrl);
    handler = () => jsonResponse({ items: [{ id: 'live-1', name: 'Live' }], meta: { total: 1 } });

    const result = await fetchAllRemoteGames([dead, live], defaultOpts);

    expect(result.statuses).toHaveLength(2);
    expect(result.statuses[0]).toMatchObject({
      repoId: 5,
      name: 'Dead',
      ok: false,
      count: 0,
    });
    expect(result.statuses[0]!.error).toBeDefined();
    expect(result.statuses[1]).toMatchObject({ repoId: 6, name: 'Live', ok: true, count: 1 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: 'live-1', repoId: 6, repoName: 'Live' });
  });

  it('keeps games already returned when a repo fails mid-pagination', async () => {
    const repo = makeRepo(7, 'Flaky', baseUrl);
    handler = (url) => {
      if (queryParam(url, 'page') === '1') {
        return jsonResponse({
          items: [{ id: 'flaky-1', name: 'Flaky One' }],
          meta: { total: 100 },
        });
      }
      return jsonResponse({ message: 'boom' }, 503);
    };

    const result = await fetchAllRemoteGames([repo], defaultOpts);

    expect(result.statuses[0]).toMatchObject({
      repoId: 7,
      ok: false,
      count: 1,
      error: 'Repository returned 503 for the game list',
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: 'flaky-1', repoId: 7, repoName: 'Flaky' });
  });

  it('marks a repo as failed when it returns a non-OK HTTP status', async () => {
    const repo = makeRepo(8, 'Broken', baseUrl);
    handler = () => jsonResponse({ message: 'unavailable' }, 503);

    const result = await fetchAllRemoteGames([repo], defaultOpts);

    expect(result.statuses[0]).toMatchObject({
      repoId: 8,
      ok: false,
      count: 0,
      error: 'Repository returned 503 for the game list',
    });
    expect(result.items).toHaveLength(0);
  });

  it('marks a repo as failed when the list body is not valid JSON', async () => {
    const repo = makeRepo(9, 'BadJson', baseUrl);
    handler = () => new Response('not json', { status: 200 });

    const result = await fetchAllRemoteGames([repo], defaultOpts);

    expect(result.statuses[0]).toMatchObject({
      repoId: 9,
      ok: false,
      count: 0,
      error: 'Repository returned an invalid game list',
    });
  });

  it('marks a repo as failed when the list payload is not a valid page', async () => {
    const repo = makeRepo(10, 'BadPayload', baseUrl);
    const invalidBodies: unknown[] = [
      null,
      [],
      'not-an-object',
      { items: 'not-an-array' },
      { items: [null] },
      { items: [['nested']] },
    ];

    for (const body of invalidBodies) {
      handler = () => jsonResponse(body);
      const result = await fetchAllRemoteGames([repo], defaultOpts);

      expect(result.statuses[0]).toMatchObject({
        repoId: 10,
        ok: false,
        count: 0,
        error: 'Repository returned an invalid game list',
      });
      expect(result.items).toHaveLength(0);
    }
  });

  it('skips items without a string id and defaults empty names to Unknown', async () => {
    const repo = makeRepo(11, 'Mixed', baseUrl);
    handler = () =>
      jsonResponse({
        items: [
          { id: 'ok-1', name: 'Valid' },
          { name: 'No Id' },
          { id: 42, name: 'Numeric Id' },
          { id: '', name: 'Empty Id' },
          { id: 'ok-2' },
          { id: 'ok-3', name: '' },
          { id: 'ok-4', name: '   ' },
        ],
        // Only the four usable items count toward the total, so paging stops.
        meta: { total: 4 },
      });

    const result = await fetchAllRemoteGames([repo], defaultOpts);

    expect(result.items.map((item) => item.id)).toEqual(['ok-1', 'ok-2', 'ok-3', 'ok-4']);
    // A missing, empty, or whitespace-only name becomes Unknown.
    expect(result.items.map((item) => item.name)).toEqual(['Valid', 'Unknown', 'Unknown', 'Unknown']);
    expect(result.statuses[0]).toMatchObject({ ok: true, count: 4, truncated: false });
  });

  it('stops collecting once the global game budget is exhausted', async () => {
    const repos = [12, 13, 14].map((n) => makeRepo(n, `Repo ${n}`, `${baseUrl}/r${n}`));
    handler = (url) => {
      const page = Number(queryParam(url, 'page') ?? '1');
      const prefix = url.pathname;
      return jsonResponse({
        items: pageOf(prefix, page),
        meta: { total: 1_000_000 },
      });
    };

    const result = await fetchAllRemoteGames(repos, defaultOpts);

    expect(result.items).toHaveLength(AGGREGATE_MAX_TOTAL_GAMES);
    expect(result.truncated).toBe(true);
    expect(result.statuses.reduce((sum, status) => sum + status.count, 0)).toBe(
      AGGREGATE_MAX_TOTAL_GAMES,
    );
    expect(result.statuses.some((status) => status.truncated)).toBe(true);
  });

  it('caps the number of pages fetched per repo', async () => {
    const repo = makeRepo(15, 'Endless', baseUrl);
    handler = (url) => {
      const page = Number(queryParam(url, 'page') ?? '1');
      return jsonResponse({
        items: pageOf('e', page),
        meta: { total: 1_000_000 },
      });
    };

    const result = await fetchAllRemoteGames([repo], defaultOpts);

    expect(result.items).toHaveLength(AGGREGATE_MAX_PAGES_PER_REPO * AGGREGATE_PER_PAGE);
    expect(result.statuses[0]).toMatchObject({
      repoId: 15,
      ok: true,
      count: AGGREGATE_MAX_PAGES_PER_REPO * AGGREGATE_PER_PAGE,
      truncated: true,
    });
    expect(result.truncated).toBe(true);
  });

  it('stops paging once the aggregation deadline expires', async () => {
    setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const repo = makeRepo(16, 'Slow', baseUrl);
    let calls = 0;
    handler = () => {
      calls++;
      if (calls === 1) {
        // Simulate a slow first page that pushes past the deadline.
        setSystemTime(new Date(Date.now() + AGGREGATE_DEADLINE_MS + 1000));
        return jsonResponse({
          items: [{ id: 'slow-1', name: 'Slow One' }],
          meta: { total: 100 },
        });
      }
      return jsonResponse({ items: [], meta: { total: 0 } });
    };

    const result = await fetchAllRemoteGames([repo], defaultOpts);

    expect(calls).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.statuses[0]).toMatchObject({
      repoId: 16,
      ok: true,
      count: 1,
      truncated: true,
    });
    expect(result.truncated).toBe(true);
  });

  it('limits the number of repos fetched concurrently', async () => {
    const repos = Array.from({ length: AGGREGATE_CONCURRENCY + 2 }, (_, i) =>
      makeRepo(20 + i, `Repo ${i}`, `${baseUrl}/c${i}`),
    );
    let inFlight = 0;
    let maxInFlight = 0;
    handler = async (url) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight--;
      return jsonResponse({
        items: [{ id: url.pathname, name: 'Concurrent' }],
        meta: { total: 1 },
      });
    };

    const result = await fetchAllRemoteGames(repos, defaultOpts);

    expect(result.statuses).toHaveLength(repos.length);
    expect(maxInFlight).toBeLessThanOrEqual(AGGREGATE_CONCURRENCY);
  });

  // Sorting is applied by the controller (sortAggregatedGames), which is not
  // exported. fetchAllRemoteGames only groups items by repo completion order, so
  // sorting is intentionally left to controller-level coverage.
});
