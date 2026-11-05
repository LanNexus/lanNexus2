import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createTestContext, TestContext, uploadForm } from './helpers/app';
import { GIF_BYTES, JPG_BYTES, makeGameZip, PNG_BYTES, WEBP_BYTES } from './helpers/zip';

describe('GET /games/:id/images/:file', () => {
  let ctx: TestContext;
  const id = 'game-1';

  const images: Record<string, Uint8Array> = {
    'icon.png': PNG_BYTES,
    'photo.jpg': JPG_BYTES,
    'anim.gif': GIF_BYTES,
    'pic.webp': WEBP_BYTES,
  };

  beforeEach(async () => {
    ctx = createTestContext();
    const res = await ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(makeGameZip({ id }, images)),
    });
    expect(res.status).toBe(201);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('serves each image with the correct MIME type and bytes', async () => {
    const cases: Array<[string, string, Uint8Array]> = [
      ['icon.png', 'image/png', PNG_BYTES],
      ['photo.jpg', 'image/jpeg', JPG_BYTES],
      ['anim.gif', 'image/gif', GIF_BYTES],
      ['pic.webp', 'image/webp', WEBP_BYTES],
    ];

    for (const [file, mime, bytes] of cases) {
      const res = await ctx.app.request(`/games/${id}/images/${file}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(mime);
      expect(res.headers.get('content-length')).toBe(String(bytes.length));
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');

      const body = new Uint8Array(await res.arrayBuffer());
      expect(Buffer.from(body).equals(Buffer.from(bytes))).toBe(true);
    }
  });

  it('returns 404 for a missing image', async () => {
    const res = await ctx.app.request(`/games/${id}/images/missing.png`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Image not found', code: 'NOT_FOUND' });
  });

  it('returns 404 for a missing game', async () => {
    const res = await ctx.app.request('/games/nope/images/icon.png');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Game not found', code: 'NOT_FOUND' });
  });

  it('rejects encoded path traversal attempts', async () => {
    // A real file outside the images directory that a traversal would target.
    writeFileSync(path.join(ctx.dir, 'secret.png'), PNG_BYTES);

    const attempts = [
      `/games/${id}/images/..%2Fsecret.png`,
      `/games/${id}/images/%2e%2e%2fsecret.png`,
      `/games/${id}/images/..%2F..%2Fdata%2Frepo.db`,
      `/games/${id}/images/..%5Csecret.png`,
      `/games/${id}/images/..%2F..%2F${id}%2Ficon.png`,
    ];

    for (const attempt of attempts) {
      const res = await ctx.app.request(attempt);
      expect(res.status).toBe(404);
    }
  });

  it('rejects a raw dot-dot segment', async () => {
    writeFileSync(path.join(ctx.dir, 'secret.png'), PNG_BYTES);
    const res = await ctx.app.request(`/games/${id}/images/../secret.png`);
    expect(res.status).toBe(404);
  });

  it('rejects an invalid game id', async () => {
    const res = await ctx.app.request('/games/..%2F..%2Fdata/images/icon.png');
    expect(res.status).toBe(404);
  });
});
