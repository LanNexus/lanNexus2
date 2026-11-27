import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createTestContext, TestContext, uploadForm } from './helpers/app';
import { makeGameZip } from './helpers/zip';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('GET /games/:id/download', () => {
  let ctx: TestContext;
  let zip: Uint8Array;
  const id = 'game-1';

  beforeEach(async () => {
    ctx = createTestContext();
    zip = makeGameZip({ id, name: 'Download Game' });
    const res = await ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(zip),
    });
    expect(res.status).toBe(201);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function download(headers: Record<string, string> = {}) {
    return ctx.app.request(`/games/${id}/download`, { headers });
  }

  it('streams the full zip with caching headers', async () => {
    const res = await download();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="Download_Game-game-1.zip"',
    );
    expect(res.headers.get('etag')).toBe(`"${sha256(zip)}"`);

    const lastModified = res.headers.get('last-modified');
    expect(lastModified).toBeTruthy();
    expect(Number.isNaN(Date.parse(lastModified as string))).toBe(false);

    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-length')).toBe(String(zip.length));
    expect(res.headers.get('x-archive-size')).toBe(String(zip.length));

    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.length).toBe(zip.length);
    expect(Buffer.from(body).equals(Buffer.from(zip))).toBe(true);
  });

  it('honours an inclusive byte range', async () => {
    const res = await download({ Range: 'bytes=0-9' });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 0-9/${zip.length}`);
    expect(res.headers.get('content-length')).toBe('10');

    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.length).toBe(10);
    expect(Buffer.from(body).equals(Buffer.from(zip.slice(0, 10)))).toBe(true);
  });

  it('honours a suffix byte range', async () => {
    const res = await download({ Range: 'bytes=-10' });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(
      `bytes ${zip.length - 10}-${zip.length - 1}/${zip.length}`,
    );
    expect(res.headers.get('content-length')).toBe('10');

    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.length).toBe(10);
    expect(Buffer.from(body).equals(Buffer.from(zip.slice(-10)))).toBe(true);
  });

  it('returns exactly the requested bytes for a mid-file range', async () => {
    const start = Math.floor(zip.length / 2);
    const end = start + 49;
    const res = await download({ Range: `bytes=${start}-${end}` });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes ${start}-${end}/${zip.length}`);
    expect(res.headers.get('content-length')).toBe('50');

    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.length).toBe(50);
    expect(Buffer.from(body).equals(Buffer.from(zip.slice(start, end + 1)))).toBe(true);
  });

  it('clamps an open-ended range to the end of the file', async () => {
    const start = zip.length - 5;
    const res = await download({ Range: `bytes=${start}-` });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(
      `bytes ${start}-${zip.length - 1}/${zip.length}`,
    );
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.length).toBe(5);
  });

  it('returns 416 for an unsatisfiable range', async () => {
    const res = await download({ Range: 'bytes=999999-' });
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe(`bytes */${zip.length}`);
  });

  it('returns 416 for a malformed range', async () => {
    for (const range of ['bytes=abc', 'bytes=5-3', 'bytes=', 'items=0-1']) {
      const res = await download({ Range: range });
      expect(res.status).toBe(416);
      expect(res.headers.get('content-range')).toBe(`bytes */${zip.length}`);
    }
  });

  it('falls back to a full response for multi-range requests', async () => {
    const res = await download({ Range: 'bytes=0-1,4-5' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String(zip.length));
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.length).toBe(zip.length);
  });

  it('returns 304 when If-None-Match matches the ETag', async () => {
    const res = await download({ 'If-None-Match': `"${sha256(zip)}"` });
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe(`"${sha256(zip)}"`);
  });

  it('returns 304 for a weak ETag match', async () => {
    const res = await download({ 'If-None-Match': `W/"${sha256(zip)}"` });
    expect(res.status).toBe(304);
  });

  it('returns 200 when If-None-Match does not match', async () => {
    const res = await download({ 'If-None-Match': '"deadbeef"' });
    expect(res.status).toBe(200);
  });

  it('returns 304 when If-Modified-Since is at or after the file mtime', async () => {
    const res = await download({
      'If-Modified-Since': new Date(Date.now() + 60_000).toUTCString(),
    });
    expect(res.status).toBe(304);
  });

  it('returns 200 when If-Modified-Since is older than the file', async () => {
    const res = await download({ 'If-Modified-Since': 'Wed, 01 Jan 2020 00:00:00 GMT' });
    expect(res.status).toBe(200);
  });

  it('returns 404 when the zip file is missing', async () => {
    rmSync(path.join(ctx.config.REPO_ZIPS_DIR, `${id}.zip`));
    const res = await download();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Game archive not found', code: 'NOT_FOUND' });
  });

  it('returns 404 for an unknown game', async () => {
    const res = await ctx.app.request('/games/nope/download');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Game not found', code: 'NOT_FOUND' });
  });
});
