import { describe, expect, it } from 'bun:test';
import { normalizeOptions } from '@/modules/avatars/avatars.options';
import { generateAvatar } from '@/modules/avatars/avatars.service';

describe('explicit avatar feature visibility', () => {
  it('shows desktop profile glasses, beard and hair without probability fields', () => {
    expect(normalizeOptions({
      accessories: 'prescription02',
      facialHair: 'beardMajestic',
      top: 'shortFlat',
    })).toEqual({
      accessories: ['prescription02'],
      facialHair: ['beardMajestic'],
      top: ['shortFlat'],
      accessoriesProbability: 100,
      facialHairProbability: 100,
      topProbability: 100,
    });
  });

  it('supports array choices and preserves explicit probabilities, including zero', () => {
    expect(normalizeOptions({
      accessories: ['round'],
      accessoriesProbability: 0,
      facialHair: ['beardLight'],
      facialHairProbability: 40,
      top: ['shortFlat'],
    })).toMatchObject({
      accessoriesProbability: 0,
      facialHairProbability: 40,
      topProbability: 100,
    });
  });

  it('hides explicitly removed features instead of randomizing them', () => {
    for (const value of [null, [], '', 'blank']) {
      expect(normalizeOptions({ accessories: value, facialHair: value })).toMatchObject({
        accessoriesProbability: 0,
        facialHairProbability: 0,
      });
    }
    expect(normalizeOptions({ top: 'noHair' }).topProbability).toBe(0);
  });

  it('preserves random defaults when no feature was selected', () => {
    expect(normalizeOptions({ seed: 'player' })).toEqual({ seed: 'player' });
    expect(normalizeOptions({ accessories: undefined })).toEqual({});
  });

  for (const format of ['svg', 'png'] as const) {
    it(`renders saved profile choices identically to desktop preview options (${format})`, async () => {
      for (const [seed, facialHair] of [
        ['', 'beardLight'],
        ['player', 'beardLight'],
        ['LAN attendee', 'beardMajestic'],
        ['another-player', 'beardMedium'],
      ]) {
        const profile = {
          seed,
          accessories: 'prescription02',
          facialHair,
          top: 'shortFlat',
          size: 64,
        };
        const render = (options: Record<string, unknown>) => generateAvatar({
          format,
          style: 'avataaars',
          rawQ: Buffer.from(JSON.stringify(options)).toString('base64url'),
        });
        const saved = await render(profile);
        const preview = await render({
          ...profile, accessoriesProbability: 100, facialHairProbability: 100, topProbability: 100,
        });
        expect(saved.contentType).toBe(preview.contentType);
        expect(saved.body).toEqual(preview.body);
        const hidden = await render({
          ...profile, accessoriesProbability: 0, facialHairProbability: 0,
        });
        expect(saved.body).not.toEqual(hidden.body);
      }
    });
  }
});
