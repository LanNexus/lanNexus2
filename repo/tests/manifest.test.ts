import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createTestContext, TestContext, uploadForm } from './helpers/app';
import { makeZip } from './helpers/zip';

describe('GET /games/:id/manifest', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  async function uploadRaw(rawManifest: string) {
    return ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(makeZip({ 'manifest.json': rawManifest })),
    });
  }

  it('returns the exact raw manifest text with a JSON content type', async () => {
    const raw = JSON.stringify(
      {
        id: 'game-1',
        name: 'Raw Text Game',
        type: 'fps',
        status: 'Published',
        play: 'play();',
        join: 'join();',
        joinBlockly: { blocks: { blocks: [{ type: 'run', id: 'join-run' }] } },
        extra: { nested: [1, 2, 3] },
      },
      null,
      2,
    );
    const uploaded = await uploadRaw(raw);
    expect(uploaded.status).toBe(201);

    const res = await ctx.app.request('/games/game-1/manifest');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await res.text()).toBe(raw);
    const detail = await ctx.app.request('/games/game-1');
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      play: 'play();',
      join: 'join();',
      joinBlockly: { blocks: { blocks: [{ type: 'run', id: 'join-run' }] } },
    });
  });

  it('preserves key order and whitespace from the original manifest', async () => {
    const raw = '{\n    "name":   "Spaced Game",\n    "type": "rpg",\n    "id": "game-9"\n}\n';
    const uploaded = await uploadRaw(raw);
    expect(uploaded.status).toBe(201);

    const res = await ctx.app.request('/games/game-9/manifest');
    expect(await res.text()).toBe(raw);
  });

  it('rejects a manifest with an oversized executables array before element parsing', async () => {
    const raw = JSON.stringify({
      id: 'game-1',
      name: 'Game',
      type: 'fps',
      executables: new Array(1001).fill(0),
    });
    const res = await uploadRaw(raw);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('returns 404 for an unknown id', async () => {
    const res = await ctx.app.request('/games/nope/manifest');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Game not found', code: 'NOT_FOUND' });
  });
});
