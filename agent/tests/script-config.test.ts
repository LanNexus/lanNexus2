import { expect, test } from 'bun:test';
import { createConfigValueGetter } from '../src/core/script-config';

test('configuration getter preserves primitive, falsy and nested JSON values without coercion', () => {
  const config = { text: '27015', port: 27015, enabled: true, disabled: false, zero: 0, empty: '', nullable: null, list: [0, false, null], nested: { port: 1234 } };
  const get = createConfigValueGetter(config);
  for (const [key, value] of Object.entries(config)) expect(get(key)).toEqual(value);
});

test('configuration keys are exact literals, not case-insensitive names or property paths', () => {
  const get = createConfigValueGetter({ Port: 1, ' port ': 2, 'nested.port': 3, nested: { port: 4 }, '': 5 });
  expect(get('Port')).toBe(1);
  expect(get(' port ')).toBe(2);
  expect(get('nested.port')).toBe(3);
  expect(get('')).toBe(5);
  for (const key of ['port', ' PORT ', 'nested.missing']) expect(() => get(key)).toThrow(/missing/i);
});

test('own special JSON keys are readable but inherited Object properties are missing', () => {
  const get = createConfigValueGetter(JSON.parse('{"__proto__":{"safe":true},"constructor":0,"toString":false}'));
  expect(get('__proto__')).toEqual({ safe: true });
  expect(get('constructor')).toBe(0);
  expect(get('toString')).toBe(false);
  const empty = createConfigValueGetter({});
  for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) expect(() => empty(key)).toThrow(/missing/i);
});

test('null-prototype configuration supports own keys without requiring Object methods', () => {
  const config = Object.assign(Object.create(null), { constructor: false, port: 0 });
  expect(createConfigValueGetter(config)('constructor')).toBe(false);
  expect(createConfigValueGetter(config)('port')).toBe(0);
  expect(() => createConfigValueGetter(config)('toString')).toThrow(/missing/i);
});

test('absent, array, primitive and nonplain configuration fails only when read', () => {
  class Config { port = 1234; }
  for (const config of [undefined, null, [], [1234], '', '{"port":1234}', 0, false, new Date(), new Config(), Object.create({ inherited: 1234 })]) {
    let get!: ReturnType<typeof createConfigValueGetter>;
    expect(() => { get = createConfigValueGetter(config); }).not.toThrow();
    expect(() => get('port')).toThrow(/plain object/i);
  }
});

test('nonstring keys are rejected rather than coerced', () => {
  const get = createConfigValueGetter({ '0': 'zero', undefined: 'literal', '[object Object]': 'object' });
  for (const key of [undefined, null, 0, false, {}, [], Symbol('key')]) {
    expect(() => get(key as unknown as string)).toThrow(/string key/i);
  }
});

test('missing-key errors do not disclose configuration values or interpolate the requested key', () => {
  const get = createConfigValueGetter({ password: 'private-config-secret', nested: { token: 'nested-secret' } });
  let message = '';
  try { get('private-requested-key'); } catch (error) { message = (error as Error).message; }
  expect(message).toMatch(/missing/i);
  for (const secret of ['private-config-secret', 'nested-secret', 'private-requested-key', 'password']) expect(message).not.toContain(secret);
});
