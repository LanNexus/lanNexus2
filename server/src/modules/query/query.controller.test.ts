import { describe, expect, it } from 'bun:test';
import { games } from 'gamedig';
import { listGameDigTypes } from './query.controller';

describe('listGameDigTypes', () => {
  it('returns a non-empty list of supported protocols', async () => {
    const { items } = await listGameDigTypes();
    expect(items.length).toBeGreaterThan(0);
  });

  it('returns items sorted by display name', async () => {
    const { items } = await listGameDigTypes();
    const names = items.map((item) => item.name);
    const sorted = [...names].sort((a, b) => a.localeCompare(b));

    expect(names).toEqual(sorted);
  });

  it('includes every registered GameDig type exactly once', async () => {
    const { items } = await listGameDigTypes();
    const types = items.map((item) => item.type);

    expect(new Set(types).size).toBe(types.length);
    expect([...types].sort()).toEqual(Object.keys(games).sort());
  });

  it('maps each registry entry to type, name, and default port', async () => {
    const { items } = await listGameDigTypes();

    for (const item of items) {
      const game = games[item.type]!;
      expect(game).toBeDefined();
      expect(item.name).toBe(game.name ?? item.type);
      expect(item.port).toBe((game.options?.port as number | undefined) ?? null);
    }
  });

  it('includes minecraft with its display name and default port', async () => {
    const { items } = await listGameDigTypes();
    const minecraft = items.find((item) => item.type === 'minecraft');

    expect(minecraft).toBeDefined();
    expect(minecraft!.name).toBe('Minecraft');
    expect(minecraft!.port).toBe(25565);
  });
});
