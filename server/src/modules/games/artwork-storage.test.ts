import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { downloadArtwork, localizeArtwork, MAX_ARTWORK_BYTES, rasterExtension } from './artwork-storage';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
let directory: string;
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'artwork-storage-test-'));
  fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async () => new Response(png)) as unknown as typeof fetch);
});
afterEach(async () => {
  fetchMock.mockRestore();
  await rm(directory, { recursive: true, force: true });
});

test('localizes duplicate URLs once and preserves null, omission, and local URLs', async () => {
  const result = await localizeArtwork({ icon: 'https://8.8.8.8/image', logo: 'https://8.8.8.8/image', imageCard: null, heroImage: '/uploads/games/saved.png' }, { directory });
  expect(result.values.icon).toMatch(/^\/uploads\/games\/[\w-]+\.png$/);
  expect(result.values.logo).toBe(result.values.icon);
  expect(result.values.imageCard).toBeNull();
  expect(result.values.heroImage).toBe('/uploads/games/saved.png');
  expect(result.values).not.toHaveProperty('headerImage');
  expect(result.files).toHaveLength(1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(Buffer.from(await Bun.file(result.files[0]!).arrayBuffer())).toEqual(png);
});

test('rejects HTML and SVG, removes partial files and earlier localized images', async () => {
  fetchMock.mockResolvedValueOnce(new Response(png)).mockResolvedValueOnce(new Response('<svg></svg>'));
  await expect(localizeArtwork({ icon: 'https://8.8.8.8/good', logo: 'https://8.8.8.8/bad.png' }, { directory })).rejects.toThrow('PNG, JPEG, GIF, or WebP');
  expect(await readdir(directory)).toEqual([]);
  expect(rasterExtension(Buffer.from('<html>image</html>'))).toBeNull();
});

test('rejects oversized content length and streamed bytes', async () => {
  fetchMock.mockResolvedValueOnce(new Response(png, { headers: { 'content-length': String(MAX_ARTWORK_BYTES + 1) } }));
  await expect(downloadArtwork('https://8.8.8.8/image', { directory })).rejects.toThrow('maximum allowed size');
  fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(MAX_ARTWORK_BYTES + 1)));
  await expect(downloadArtwork('https://8.8.8.8/image', { directory })).rejects.toThrow('maximum allowed size');
  expect(await readdir(directory)).toEqual([]);
});

test('rejects unsupported schemes, embedded credentials, and private hosts before fetch', async () => {
  for (const icon of ['ftp://8.8.8.8/image', 'data:image/png;base64,abc', '', 'https://user:secret@8.8.8.8/image', 'http://127.0.0.1/image', 'http://[::1]/image']) {
    await expect(localizeArtwork({ icon }, { directory })).rejects.toThrow();
  }
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual([]);
});

test('rechecks redirect credentials and private destinations', async () => {
  for (const location of ['https://user:secret@8.8.8.8/image', 'http://127.0.0.1/image', 'file:///image']) {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
    await expect(downloadArtwork('https://8.8.8.8/image', { directory })).rejects.toThrow();
  }
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(await readdir(directory)).toEqual([]);
});

test('honors an already aborted caller', async () => {
  await expect(downloadArtwork('https://8.8.8.8/image', { directory, signal: AbortSignal.abort() })).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual([]);
});
