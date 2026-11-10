import { afterEach, expect, test } from 'bun:test';
import { api } from '../src/api/axios';
import { downloadFinderArtwork, updateGame } from '../src/api/games';

const originalAdapter = api.defaults.adapter;
afterEach(() => {
  api.defaults.adapter = originalAdapter;
});

test('downloads selected artwork separately from saving the existing game', async () => {
  const requests: string[] = [];
  api.defaults.adapter = async (config) => {
    requests.push(`${config.method} ${config.url}`);
    const body = JSON.parse(config.data);
    if (config.url === '/games/finder/artwork') {
      expect(body).toEqual({ sgdbId: '123', assets: { grid: 1, icon: 4 } });
      return {
        data: { imageCard: '/uploads/games/card.png', icon: '/uploads/games/icon.png' },
        status: 201, statusText: 'Created', headers: {}, config,
      };
    }
    expect(body).toEqual({
      name: 'Unsaved name', steamGridDbId: '123',
      imageCard: '/uploads/games/card.png', icon: '/uploads/games/icon.png',
      logo: '/uploads/games/existing-logo.png',
    });
    return { data: { id: 'existing-game', ...body }, status: 200, statusText: 'OK', headers: {}, config };
  };
  const images = await downloadFinderArtwork({ sgdbId: '123', assets: { grid: 1, icon: 4 } });
  expect(requests).toEqual(['post /games/finder/artwork']);
  const game = await updateGame('existing-game', {
    name: 'Unsaved name', steamGridDbId: '123',
    logo: '/uploads/games/existing-logo.png', ...images,
  });
  expect(game.id).toBe('existing-game');
  expect(requests).toEqual(['post /games/finder/artwork', 'patch /games/existing-game']);
});

test('artwork API errors propagate instead of applying an empty result', async () => {
  api.defaults.adapter = async () => { throw new Error('Artwork download failed'); };
  await expect(downloadFinderArtwork({ sgdbId: '123', assets: { icon: 4 } }))
    .rejects.toThrow('Artwork download failed');
});
