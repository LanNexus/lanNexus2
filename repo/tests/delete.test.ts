import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { countAll } from '@/db/games.repository';
import { createTestContext, TestContext, uploadForm } from './helpers/app';
import { makeGameZip, PNG_BYTES } from './helpers/zip';

describe('DELETE /games/:id', () => {
  let ctx: TestContext;
  const id = 'game-1';

  beforeEach(async () => {
    ctx = createTestContext();
    const res = await ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(makeGameZip({ id }, { 'icon.png': PNG_BYTES })),
    });
    expect(res.status).toBe(201);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('removes the zip, the images directory, and the database row', async () => {
    const res = await ctx.app.request(`/games/${id}`, { method: 'DELETE' });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');

    expect(existsSync(path.join(ctx.config.REPO_ZIPS_DIR, `${id}.zip`))).toBe(false);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, id))).toBe(false);
    expect(countAll(ctx.db)).toBe(0);

    const detail = await ctx.app.request(`/games/${id}`);
    expect(detail.status).toBe(404);

    const list = await ctx.app.request('/games');
    const body = (await list.json()) as { items: unknown[] };
    expect(body.items).toEqual([]);
  });

  it('returns 404 for an unknown id', async () => {
    const res = await ctx.app.request('/games/nope', { method: 'DELETE' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Game not found', code: 'NOT_FOUND' });
  });

  it('returns 404 when deleting the same id twice', async () => {
    const first = await ctx.app.request(`/games/${id}`, { method: 'DELETE' });
    expect(first.status).toBe(204);

    const second = await ctx.app.request(`/games/${id}`, { method: 'DELETE' });
    expect(second.status).toBe(404);
  });
});
