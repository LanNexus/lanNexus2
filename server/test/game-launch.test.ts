import { expect, test } from 'bun:test';
import { composeGameLaunch } from '@/modules/games/game-launch';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

test('launch composition preserves legacy commands and absent launch operations', () => {
  expect(composeGameLaunch(null, 'launch();')).toBe('launch();');
  expect(composeGameLaunch('  ', 'launch();')).toBe('launch();');
  expect(composeGameLaunch('prepare();', null)).toBeNull();
  expect(composeGameLaunch('prepare();', '')).toBe('');
});

test('preparation runs first and shares variables with either launch command', async () => {
  const events: string[] = [];
  const source = composeGameLaunch('await record("prepare"); let nickname = "player";', 'nickname += "!"; await record(nickname);');
  await new AsyncFunction('record', source)(async (value: string) => events.push(value));
  expect(events).toEqual(['prepare', 'player!']);
});

test('existing launch locals can shadow hook variables', async () => {
  const events: string[] = [];
  await new AsyncFunction('record', composeGameLaunch('let nickname = "hook";', 'let nickname = "launch"; record(nickname);'))(
    (value: string) => events.push(value),
  );
  expect(events).toEqual(['launch']);
});

test('a failed hook prevents launch', async () => {
  let launched = false;
  await expect(new AsyncFunction('launch', composeGameLaunch('throw new Error("preparation failed");', 'launch();'))(
    () => { launched = true; },
  )).rejects.toThrow('preparation failed');
  expect(launched).toBe(false);
});