import { expect, test } from 'bun:test';
import { createRconProtocolRegistry, getRconProtocol, type RconProtocol } from '../src/modules/servers/rcon/protocols';

test('RCON protocol registry dispatches only explicitly registered adapters', async () => {
  const adapter: RconProtocol = {
    id: 'test-protocol', label: 'Test protocol', maxCommandBytes: 5,
    validateCommand: (command) => command.startsWith('/'),
    execute: async (_target, command) => `test:${command}`,
  };
  const registry = createRconProtocolRegistry([adapter]);
  expect(registry.list()).toEqual([{ id: 'test-protocol', label: 'Test protocol' }]);
  expect(registry.get('__proto__')).toBeUndefined();
  expect(registry.get('test-protocol')?.validateCommand('/ping')).toBe(true);
  expect(registry.get('test-protocol')?.validateCommand('ping')).toBe(false);
  expect(await registry.get('test-protocol')?.execute({ host: '127.0.0.1', port: 1, password: 'secret' }, '/ping')).toBe('test:/ping');
  expect(() => createRconProtocolRegistry([adapter, adapter])).toThrow();
  expect(getRconProtocol('unknown')).toBeUndefined();
});