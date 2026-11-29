import { afterEach, expect, test } from 'bun:test';
import { api } from '../src/api/axios';
import { getGameServerConnection, listGameServers, type MatchmakingConnection, type MatchmakingServer } from '../src/api/servers';

const originalAdapter = api.defaults.adapter;
afterEach(() => { api.defaults.adapter = originalAdapter; });

test('matchmaking listing uses the selected game path and only listing filters', async () => {
  const item: MatchmakingServer = {
    serverId: 12, gameId: 'game/id', name: 'Selected', status: 'running', installStatus: 'idle',
    agentStatus: 'online', ipAddress: '8.8.8.8', serverPort: 25566, currentPlayers: 3,
    maxPlayers: 16, canAttemptJoin: true,
  };
  const result = { items: [item], meta: { page: 2, perPage: 10, total: 11, totalPages: 2 } };
  api.defaults.adapter = async (config) => {
    expect(config.method).toBe('get');
    expect(config.url).toBe('/games/game%2Fid/servers');
    expect(config.params).toEqual({ page: 2, perPage: 10, status: 'running', search: 'Selected' });
    return { data: result, status: 200, statusText: 'OK', headers: {}, config };
  };
  expect(await listGameServers('game/id', { page: 2, perPage: 10, status: 'running', search: 'Selected' })).toEqual(result);
});

test('selected connection uses the read-only game/server path and returns a flat typed result', async () => {
  const result: MatchmakingConnection = {
    gameId: 'game/id', serverId: 12, ipAddress: '2606:4700:4700::1111', serverPort: 25566,
    connect: '[2606:4700:4700::1111]:25566', currentPlayers: 3, maxPlayers: 16,
    queriedAt: new Date().toISOString(), verified: true,
  };
  api.defaults.adapter = async (config) => {
    expect(config.method).toBe('get');
    expect(config.url).toBe('/games/game%2Fid/servers/12/connection');
    expect(config.params).toBeUndefined();
    return { data: result, status: 200, statusText: 'OK', headers: {}, config };
  };
  expect(await getGameServerConnection('game/id', 12)).toEqual(result);
});

test('failed connection checks propagate without lifecycle requests or automatic retries', async () => {
  let calls = 0;
  api.defaults.adapter = async (config) => {
    calls++;
    expect(config.method).toBe('get');
    throw new Error('Server health verification failed');
  };
  await expect(getGameServerConnection('game', 12)).rejects.toThrow('Server health verification failed');
  expect(calls).toBe(1);
});