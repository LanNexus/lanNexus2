import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createTestContext, type TestContext, uploadForm } from './helpers/app';
import { makeGameZip } from './helpers/zip';

describe('game platform round trips', () => {
  let ctx: TestContext;
  beforeEach(() => { ctx = createTestContext(); });
  afterEach(() => ctx.cleanup());

  it.each([undefined, 'archive', 'steam'])('serves %s as independent metadata on upload, list, and detail', async (platform) => {
    const uploaded = await ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(makeGameZip({ type: 'custom', steamAppId: '730', ...(platform === undefined ? {} : { platform }) })),
    });
    expect(uploaded.status).toBe(201);
    const expected = { platform: platform ?? 'archive', type: 'custom' };
    const detail = await ctx.app.request('/games/game-1');
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject(expected);
    const list = await ctx.app.request('/games');
    const listing = await list.json() as { items: Record<string, unknown>[] };
    expect(listing.items).toContainEqual(expect.objectContaining(expected));
    // Raw manifest delivery retains the original bytes for legacy exporters.
    const manifest = await (await ctx.app.request('/games/game-1/manifest')).json() as Record<string, unknown>;
    if (platform === undefined) expect(manifest).not.toHaveProperty('platform');
    else expect(manifest.platform).toBe(platform);
  });

  it.each(['Steam', 'ARCHIVE', 'custom', '', null, 1])('rejects invalid manifest platform %j', async (platform) => {
    const response = await ctx.app.request('/games', {
      method: 'POST', body: uploadForm(makeGameZip({ platform })),
    });
    expect(response.status).toBe(400);
    expect((await ctx.app.request('/games/game-1')).status).toBe(404);
  });
});
