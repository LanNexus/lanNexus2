import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { GameDig } from 'gamedig';
import type { GameDigQueryOptions, GameDigState } from 'gamedig';
import { BadRequestError, BadGatewayError } from '@/shared/errors';
import { clearStatusCache, queryGameServer } from './gamedig.service';

function rawState(overrides: Partial<GameDigState> = {}): GameDigState {
  return {
    name: 'Test Server',
    map: 'de_dust2',
    password: false,
    numplayers: 3,
    maxplayers: 16,
    players: [{ name: 'Alice', raw: { score: 12 } }],
    bots: [{ name: 'Bot', raw: { score: 5 } }],
    connect: '8.8.8.8:27015',
    ping: 42,
    queryPort: 27015,
    version: '1.0.0',
    raw: {},
    ...overrides,
  };
}

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('Expected the promise to reject, but it resolved');
}

beforeEach(() => {
  clearStatusCache();
});

afterEach(() => {
  mock.restore();
  clearStatusCache();
});

describe('queryGameServer type validation', () => {
  it('rejects unknown game types', async () => {
    const querySpy = spyOn(GameDig, 'query');
    const err = await catchError(queryGameServer({ type: 'not-a-real-game', host: '8.8.8.8' }));

    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toContain('Unknown GameDig type');
    expect(querySpy).not.toHaveBeenCalled();
  });

  it('rejects protocol-prefixed types', async () => {
    const querySpy = spyOn(GameDig, 'query');
    const err = await catchError(queryGameServer({ type: 'protocol-minecraft', host: '8.8.8.8' }));

    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toContain('Protocol-prefixed');
    expect(querySpy).not.toHaveBeenCalled();
  });

  it('accepts a type from the real GameDig registry', async () => {
    const querySpy = spyOn(GameDig, 'query').mockResolvedValue(rawState());
    const status = await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });

    expect(status.type).toBe('minecraft');
    expect(querySpy).toHaveBeenCalledTimes(1);
  });
});

describe('queryGameServer SSRF guard', () => {
  it('rejects literal private and reserved IPv4 addresses', async () => {
    const querySpy = spyOn(GameDig, 'query');
    const privateHosts = [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '0.0.0.0',
      '255.255.255.255',
    ];

    for (const host of privateHosts) {
      const err = await catchError(queryGameServer({ type: 'minecraft', host }));
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toContain('private or reserved');
    }

    expect(querySpy).not.toHaveBeenCalled();
  });

  it('rejects literal loopback and reserved IPv6 addresses', async () => {
    const querySpy = spyOn(GameDig, 'query');
    const privateHosts = ['::1', '::', 'fe80::1', 'fc00::1', 'ff02::1'];

    for (const host of privateHosts) {
      const err = await catchError(queryGameServer({ type: 'minecraft', host }));
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toContain('private or reserved');
    }

    expect(querySpy).not.toHaveBeenCalled();
  });

  it('rejects hostnames that resolve to a private address', async () => {
    const querySpy = spyOn(GameDig, 'query');
    const err = await catchError(queryGameServer({ type: 'minecraft', host: 'localhost' }));

    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toContain('private or reserved');
    expect(querySpy).not.toHaveBeenCalled();
  });

  it('allows a public literal address through to the query', async () => {
    const querySpy = spyOn(GameDig, 'query').mockResolvedValue(rawState());
    const status = await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });

    expect(status.host).toBe('8.8.8.8');
    expect(querySpy).toHaveBeenCalledTimes(1);
  });
});

describe('queryGameServer normalization', () => {
  it('normalizes a full GameDig state', async () => {
    spyOn(GameDig, 'query').mockResolvedValue(rawState());

    const status = await queryGameServer({ type: 'minecraft', host: '8.8.8.8', port: 25565 });

    expect(status.online).toBe(true);
    expect(status.type).toBe('minecraft');
    expect(status.host).toBe('8.8.8.8');
    expect(status.port).toBe(27015);
    expect(status.name).toBe('Test Server');
    expect(status.map).toBe('de_dust2');
    expect(status.password).toBe(false);
    expect(status.playerCount).toBe(3);
    expect(status.maxPlayers).toBe(16);
    expect(status.players).toEqual([{ name: 'Alice', score: 12 }]);
    expect(status.bots).toEqual([{ name: 'Bot', score: 5 }]);
    expect(status.connect).toBe('8.8.8.8:27015');
    expect(status.ping).toBe(42);
    expect(status.version).toBe('1.0.0');
    expect(status.cached).toBe(false);
    expect(Number.isNaN(Date.parse(status.queriedAt))).toBe(false);
  });

  it('coerces numeric player scores and nulls non-numeric ones', async () => {
    spyOn(GameDig, 'query').mockResolvedValue(
      rawState({
        players: [
          { name: 'Numeric', raw: { score: 10 } },
          { name: 'String', raw: { score: '4' } },
          { name: 'NoScore' },
          { name: 'NonNumeric', raw: { score: 'abc' } },
        ],
        bots: [{ name: 'Bot', raw: { score: 2 } }],
      }),
    );

    const status = await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });

    expect(status.players).toEqual([
      { name: 'Numeric', score: 10 },
      { name: 'String', score: 4 },
      { name: 'NoScore', score: null },
      { name: 'NonNumeric', score: null },
    ]);
    expect(status.bots).toEqual([{ name: 'Bot', score: 2 }]);
  });

  it('normalizes Xonotic player counts returned as text', async () => {
    spyOn(GameDig, 'query').mockResolvedValue(rawState({ numplayers: '0', maxplayers: '8' }));

    const status = await queryGameServer({ type: 'xonotic', host: '8.8.8.8' });

    expect(status.playerCount).toBe(0);
    expect(status.maxPlayers).toBe(8);
  });

  it('defaults missing fields to safe empty values', async () => {
    spyOn(GameDig, 'query').mockResolvedValue({ queryPort: 0 } as unknown as GameDigState);

    const status = await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });

    expect(status.port).toBeNull();
    expect(status.name).toBe('');
    expect(status.map).toBe('');
    expect(status.password).toBe(false);
    expect(status.playerCount).toBe(0);
    expect(status.maxPlayers).toBe(0);
    expect(status.players).toEqual([]);
    expect(status.bots).toEqual([]);
    expect(status.connect).toBe('');
    expect(status.ping).toBe(0);
    expect(status.version).toBe('');
  });
});

describe('queryGameServer caching', () => {
  it('caches results and flags cache hits', async () => {
    const querySpy = spyOn(GameDig, 'query').mockResolvedValue(rawState());

    const first = await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });
    const second = await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });

    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.queriedAt).toBe(first.queriedAt);
    expect(querySpy).toHaveBeenCalledTimes(1);
  });

  it('keys the cache by port', async () => {
    const querySpy = spyOn(GameDig, 'query').mockResolvedValue(rawState());

    await queryGameServer({ type: 'minecraft', host: '8.8.8.8', port: 25565 });
    await queryGameServer({ type: 'minecraft', host: '8.8.8.8', port: 25566 });

    expect(querySpy).toHaveBeenCalledTimes(2);
  });

  it('keys the cache by type', async () => {
    const querySpy = spyOn(GameDig, 'query').mockResolvedValue(rawState());

    await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });
    await queryGameServer({ type: 'csgo', host: '8.8.8.8' });

    expect(querySpy).toHaveBeenCalledTimes(2);
  });

  it('clearStatusCache forces a fresh query', async () => {
    const querySpy = spyOn(GameDig, 'query').mockResolvedValue(rawState());

    await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });
    clearStatusCache();
    const again = await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });

    expect(again.cached).toBe(false);
    expect(querySpy).toHaveBeenCalledTimes(2);
  });
});

describe('queryGameServer error mapping', () => {
  it('wraps query failures in BadGatewayError', async () => {
    spyOn(GameDig, 'query').mockRejectedValue(new Error('socket timeout'));

    const err = await catchError(queryGameServer({ type: 'minecraft', host: '8.8.8.8' }));

    expect(err).toBeInstanceOf(BadGatewayError);
    expect((err as Error).message).toBe('Game server query failed: socket timeout');
  });

  it('maps non-Error rejections to a generic message', async () => {
    spyOn(GameDig, 'query').mockRejectedValue('boom');

    const err = await catchError(queryGameServer({ type: 'minecraft', host: '8.8.8.8' }));

    expect(err).toBeInstanceOf(BadGatewayError);
    expect((err as Error).message).toBe('Game server query failed: Unknown error');
  });
});

describe('queryGameServer query options', () => {
  it('passes the required options and omits undefined tuning fields', async () => {
    const querySpy = spyOn(GameDig, 'query').mockResolvedValue(rawState());

    await queryGameServer({ type: 'minecraft', host: '8.8.8.8' });

    const options = querySpy.mock.calls[0]![0];
    expect(options.type).toBe('minecraft');
    expect(options.host).toBe('8.8.8.8');
    expect(options.givenPortOnly).toBe(true);
    expect(options.portCache).toBe(false);
    expect(options.port).toBeUndefined();
    expect(options.socketTimeout).toBeUndefined();
    expect(options.attemptTimeout).toBeUndefined();
    expect(options.maxRetries).toBeUndefined();
  });

  it('forwards port and tuning options when provided', async () => {
    const querySpy = spyOn(GameDig, 'query').mockResolvedValue(rawState());

    await queryGameServer({
      type: 'minecraft',
      host: '8.8.8.8',
      port: 25565,
      socketTimeout: 1000,
      attemptTimeout: 5000,
      maxRetries: 2,
    });

    const options = querySpy.mock.calls[0]![0];
    expect(options.port).toBe(25565);
    expect(options.socketTimeout).toBe(1000);
    expect(options.attemptTimeout).toBe(5000);
    expect(options.maxRetries).toBe(2);
  });

  it('forwards maxRetries when it is zero', async () => {
    const querySpy = spyOn(GameDig, 'query').mockResolvedValue(rawState());

    await queryGameServer({ type: 'minecraft', host: '8.8.8.8', maxRetries: 0 });

    const options = querySpy.mock.calls[0]![0];
    expect(options.maxRetries).toBe(0);
  });
});
