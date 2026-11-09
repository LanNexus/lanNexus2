import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createPinia, setActivePinia } from 'pinia';
import { api } from '../src/api/axios';
import { useAuthStore } from '../src/stores/auth';
import type { AuthConfig } from '../src/api/auth';

const originalAdapter = api.defaults.adapter;

beforeEach(() => {
  setActivePinia(createPinia());
});

afterEach(() => {
  api.defaults.adapter = originalAdapter;
});

for (const mode of ['basic', 'discord'] as const) {
  test(`Discord controls follow the server's ${mode} auth mode`, async () => {
    api.defaults.adapter = async (config) => {
      expect(config.method).toBe('get');
      expect(config.url).toBe('/auth/config');
      const data: AuthConfig = {
        serverId: 'test-server',
        serverName: 'Test Server',
        mode,
        protocolVersion: 1,
      };
      return { data, status: 200, statusText: 'OK', headers: {}, config };
    };

    const auth = useAuthStore();
    expect(auth.discordEnabled).toBe(false);
    await auth.loadConfig();
    expect(auth.discordEnabled).toBe(mode === 'discord');
  });
}

test('Discord controls stay hidden during loading and on configuration failure', async () => {
  const auth = useAuthStore();
  auth.discordEnabled = true;
  api.defaults.adapter = async () => {
    expect(auth.discordEnabled).toBe(false);
    throw new Error('Server unavailable');
  };

  await expect(auth.loadConfig()).rejects.toThrow('Server unavailable');
  expect(auth.discordEnabled).toBe(false);
});
