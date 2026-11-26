import { afterEach, expect, spyOn, test } from 'bun:test';
import path from 'node:path';
import crypto from 'node:crypto';
import { rm } from 'node:fs/promises';
import { UPLOAD_DIR } from '@/middleware/upload';
import { downloadFinderArtwork } from './artwork.service';
import { steamgridDbProvider } from './providers/steamgriddb';
import type { FinderAssets } from './types';

const assets: FinderAssets = {
  grids: [{ id: 1, url: 'https://8.8.8.8/card.png', thumb: '', score: 1, style: '' }],
  heroes: [{ id: 2, url: 'https://8.8.8.8/hero.png', thumb: '', score: 1, style: '' }],
  logos: [{ id: 3, url: 'https://8.8.8.8/logo.png', thumb: '', score: 1, style: '' }],
  icons: [{ id: 4, url: 'https://8.8.8.8/icon.png', thumb: '', score: 1, style: '' }],
};
const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const paths: string[] = [];
const restores: (() => void)[] = [];

function setup() {
  const provider = spyOn(steamgridDbProvider, 'getAssets').mockResolvedValue(assets);
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async () => new Response(image)) as unknown as typeof fetch);
  const randomUUID = crypto.randomUUID;
  const uuidMock = spyOn(crypto, 'randomUUID').mockImplementation(() => {
    const id = randomUUID();
    paths.push(path.join(UPLOAD_DIR, `${id}.png`));
    return id;
  });
  restores.push(() => provider.mockRestore(), () => fetchMock.mockRestore(), () => uuidMock.mockRestore());
  return { provider, fetchMock };
}

afterEach(async () => {
  for (const restore of restores.splice(0)) restore();
  for (const file of paths.splice(0)) await rm(file, { force: true });
});

test('downloads only selected artwork as local full-resolution images', async () => {
  const { provider, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(new Response(image)).mockResolvedValueOnce(new Response(image));
  const result = await downloadFinderArtwork({ sgdbId: '123', assets: { grid: 1, icon: 4 } });
  expect(provider).toHaveBeenCalledWith('123');
  expect(Object.keys(result)).toEqual(['imageCard', 'icon']);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    assets.grids[0]!.url, assets.icons[0]!.url,
  ]);
  for (const [field, url] of Object.entries(result)) {
    expect(url).toMatch(/^\/uploads\/games\/[\w-]+\.png$/);
    const file = path.join(UPLOAD_DIR, path.basename(url));
    expect(Buffer.from(await Bun.file(file).arrayBuffer())).toEqual(image);
  }
});

test('rejects stale or wrong-category asset IDs before downloading anything', async () => {
  const { fetchMock } = setup();
  await expect(downloadFinderArtwork({ sgdbId: '123', assets: { grid: 1, icon: 2 } }))
    .rejects.toThrow('Selected icon artwork is no longer available');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('surfaces download failure and removes earlier downloads', async () => {
  const { fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(new Response(image))
    .mockResolvedValueOnce(new Response('unavailable', { status: 502 }));
  await expect(downloadFinderArtwork({ sgdbId: '123', assets: { grid: 1, hero: 2 } }))
    .rejects.toThrow('Failed to download heroImage artwork');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  for (const file of paths) expect(await Bun.file(file).exists()).toBe(false);
});

test('surfaces provider failures without downloading anything', async () => {
  const { provider, fetchMock } = setup();
  provider.mockRejectedValueOnce(new Error('SteamGridDB unavailable'));
  await expect(downloadFinderArtwork({ sgdbId: '123', assets: { icon: 4 } }))
    .rejects.toThrow('SteamGridDB unavailable');
  expect(fetchMock).not.toHaveBeenCalled();
});
