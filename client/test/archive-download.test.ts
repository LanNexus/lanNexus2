import { afterEach, expect, test } from 'bun:test';
import { api } from '../src/api/axios';
import { exportGame } from '../src/api/games';
import { exportServer } from '../src/api/servers';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalBaseURL = api.defaults.baseURL;
const originalAdapter = api.defaults.adapter;

afterEach(() => {
  for (const [key, descriptor] of [['window', originalWindow], ['document', originalDocument]] as const) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  api.defaults.baseURL = originalBaseURL;
  api.defaults.adapter = originalAdapter;
});

function mockBrowser(failClick = false) {
  const events: string[] = [];
  const link = {
    href: '',
    download: 'unset',
    click() {
      events.push('click');
      if (failClick) throw new Error('Download could not start');
    },
    remove() { events.push('remove'); },
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { location: { origin: 'https://lan.example' } },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement(tag: string) { expect(tag).toBe('a'); return link; },
      body: { appendChild(child: unknown) { expect(child).toBe(link); events.push('append'); } },
    },
  });
  // Any archive request through Axios would buffer its response in JavaScript.
  api.defaults.adapter = async () => { throw new Error('Must not fetch archive with Axios'); };
  return { link, events };
}

test('game exports use a same-origin native attachment download with encoded IDs', async () => {
  const { link, events } = mockBrowser();
  expect(await exportGame('game/id')).toBeUndefined();
  expect(link.href).toBe('https://lan.example/api/v1/games/game%2Fid/export');
  expect(link.download).toBe('');
  expect(events).toEqual(['append', 'click', 'remove']);
});

test('server exports use the configured same-origin API prefix without fetching a blob', async () => {
  const { link, events } = mockBrowser();
  api.defaults.baseURL = '/custom/api';
  expect(await exportServer(42)).toBeUndefined();
  expect(link.href).toBe('https://lan.example/custom/api/servers/42/export');
  expect(events).toEqual(['append', 'click', 'remove']);
});

test('cross-origin download configuration is rejected before creating a request', async () => {
  const { events } = mockBrowser();
  api.defaults.baseURL = 'https://other.example/api/v1';
  await expect(exportGame('game')).rejects.toThrow('same origin');
  expect(events).toEqual([]);
});

test('failure to initiate a download propagates and removes the temporary link', async () => {
  const { events } = mockBrowser(true);
  await expect(exportServer(42)).rejects.toThrow('Download could not start');
  expect(events).toEqual(['append', 'click', 'remove']);
});
