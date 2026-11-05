import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  createTestContext,
  PUBLIC_URL,
  TestContext,
  uploadForm,
} from './helpers/app';
import { makeGameZip } from './helpers/zip';

interface Summary {
  id: string;
  name: string;
  type: string;
  status: string;
  description: string | null;
  needsKey: boolean;
  icon: string | null;
  logo: string | null;
  headerImage: string | null;
  imageCard: string | null;
  heroImage: string | null;
  executable: string | null;
  executables: string[];
  downloadUrl: string;
  size: number;
  sha256: string;
  updatedAt: string;
  steamAppId: string | null;
  rawgId: string | null;
  steamGridDbId: string | null;
}

interface ListResponse {
  items: Summary[];
  meta: { page: number; perPage: number; total: number; totalPages: number };
}

describe('GET /games', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  async function list(query = ''): Promise<ListResponse> {
    const res = await ctx.app.request(`/games${query}`);
    expect(res.status).toBe(200);
    return (await res.json()) as ListResponse;
  }

  async function seed(): Promise<void> {
    const games = [
      { id: 'game-a', name: 'Alpha', type: 'fps', status: 'Published', description: 'First game' },
      {
        id: 'game-b',
        name: 'Bravo',
        type: 'rpg',
        status: 'Draft',
        description: 'Second game with unique words',
      },
      { id: 'game-c', name: 'Charlie', type: 'fps', status: 'Published', description: 'Third game' },
    ];
    for (const game of games) {
      const res = await ctx.app.request('/games', {
        method: 'POST',
        body: uploadForm(makeGameZip(game)),
      });
      expect(res.status).toBe(201);
    }
  }

  it('returns an empty list and meta for a fresh database', async () => {
    const body = await list();
    expect(body).toEqual({
      items: [],
      meta: { page: 1, perPage: 20, total: 0, totalPages: 0 },
    });
  });

  it('returns summary objects with absolute image URLs', async () => {
    await seed();
    const body = await list();
    expect(body.items).toHaveLength(3);

    const alpha = body.items.find((item) => item.id === 'game-a');
    expect(alpha).toBeDefined();
    expect(alpha).toMatchObject({
      id: 'game-a',
      name: 'Alpha',
      type: 'fps',
      status: 'Published',
      description: 'First game',
      needsKey: false,
      icon: `${PUBLIC_URL}/games/game-a/images/icon.png`,
      logo: null,
      executable: null,
      executables: [],
      downloadUrl: `${PUBLIC_URL}/games/game-a/download`,
      steamAppId: null,
      rawgId: null,
      steamGridDbId: null,
    });
    expect(typeof alpha?.size).toBe('number');
    expect(typeof alpha?.sha256).toBe('string');
    expect(alpha?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof alpha?.updatedAt).toBe('string');
  });

  it('matches the search term against the name', async () => {
    await seed();
    const body = await list('?search=ravo');
    expect(body.items.map((item) => item.id)).toEqual(['game-b']);
  });

  it('matches the search term against the description', async () => {
    await seed();
    const body = await list('?search=unique');
    expect(body.items.map((item) => item.id)).toEqual(['game-b']);
  });

  it('returns no items when the search term matches nothing', async () => {
    await seed();
    const body = await list('?search=does-not-exist');
    expect(body.items).toEqual([]);
    expect(body.meta.total).toBe(0);
  });

  it('filters by type exactly', async () => {
    await seed();
    const body = await list('?type=fps');
    expect(body.items.map((item) => item.id)).toEqual(['game-a', 'game-c']);
  });

  it('filters by status exactly', async () => {
    await seed();
    const body = await list('?status=Draft');
    expect(body.items.map((item) => item.id)).toEqual(['game-b']);
  });

  it('combines search and exact filters', async () => {
    await seed();
    const body = await list('?type=fps&status=Published&search=game');
    expect(body.items.map((item) => item.id)).toEqual(['game-a', 'game-c']);
  });

  it('paginates results and reports the correct meta', async () => {
    await seed();
    const page1 = await list('?page=1&limit=2');
    expect(page1.items.map((item) => item.id)).toEqual(['game-a', 'game-b']);
    expect(page1.meta).toEqual({ page: 1, perPage: 2, total: 3, totalPages: 2 });

    const page2 = await list('?page=2&limit=2');
    expect(page2.items.map((item) => item.id)).toEqual(['game-c']);
    expect(page2.meta).toEqual({ page: 2, perPage: 2, total: 3, totalPages: 2 });
  });

  it('supports the perPage alias', async () => {
    await seed();
    const body = await list('?perPage=1');
    expect(body.items).toHaveLength(1);
    expect(body.meta.perPage).toBe(1);
  });

  it('rejects a non-positive page number', async () => {
    const res = await ctx.app.request('/games?page=0');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
  });

  it('rejects a limit above the maximum', async () => {
    const res = await ctx.app.request('/games?limit=1000');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
  });
});
