import { expect, test } from 'bun:test';
import { getAvatarUrl } from '../src/api/avatars';

test('avatar URLs bypass cached images from before the visibility fix', () => {
  for (const format of ['svg', 'png'] as const) {
    const url = new URL(getAvatarUrl({ accessories: 'prescription02', facialHair: 'beardLight' }, format), 'https://lan.example');
    expect(url.pathname).toBe(`/api/v1/avatars/avataaars.${format}`);
    expect(url.searchParams.get('v')).toBe('2');
    expect(JSON.parse(atob(url.searchParams.get('q')!.replace(/-/g, '+').replace(/_/g, '/')))).toEqual({
      accessories: 'prescription02', facialHair: 'beardLight',
    });
  }
});

test('editing the same player profile produces a new image URL', () => {
  const profile = { seed: 'player', accessories: 'prescription02', facialHair: 'beardLight' };
  const original = getAvatarUrl(profile);
  profile.facialHair = 'beardMajestic';
  const changed = getAvatarUrl(profile);
  expect(changed).not.toBe(original);
  profile.facialHair = 'beardLight';
  expect(getAvatarUrl(profile)).toBe(original);
});
