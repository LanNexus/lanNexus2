import { describe, expect, it } from 'bun:test';
import {
  SERVER_CONFIG_MAX_DEPTH, isServerConfigJson, resolveServerConfigFields,
  serverConfigFieldsSchema, serverConfigSchema, validateServerConfigValues,
} from './servers.config';
import type { ServerConfigField } from './servers.config';

describe('server configuration definitions', () => {
  it('infers legacy types only when definitions are absent, not explicitly empty', () => {
    const values = { text: '', count: 0, enabled: false, nil: null, list: [], object: {} };
    const expected: ServerConfigField[] = [
      { key: 'text', type: 'text' }, { key: 'count', type: 'number' },
      { key: 'enabled', type: 'boolean' }, { key: 'nil', type: 'json' },
      { key: 'list', type: 'json' }, { key: 'object', type: 'json' },
    ];
    expect(resolveServerConfigFields(null, values)).toEqual(expected);
    expect(resolveServerConfigFields(undefined, values)).toEqual(expected);
    expect(resolveServerConfigFields([], values)).toEqual([]);
    expect(resolveServerConfigFields(null, null)).toEqual([]);
  });

  it('rejects duplicate, blank, oversized and unknown definitions without trimming exact keys', () => {
    for (const fields of [
      [{ key: ' ', type: 'text' }], [{ key: 'a'.repeat(256), type: 'text' }],
      [{ key: 'port', type: 'number' }, { key: 'port', type: 'text' }],
      [{ key: 'port', type: 'integer' }], [{ key: 'port', type: 'number', value: 1 }],
      Array.from({ length: 101 }, (_, index) => ({ key: String(index), type: 'text' })),
    ]) expect(serverConfigFieldsSchema.safeParse(fields).success).toBe(false);
    const fields: ServerConfigField[] = [{ key: 'port', type: 'number' }, { key: ' port ', type: 'text' }];
    expect(serverConfigFieldsSchema.parse(fields)).toEqual(fields);
  });
});

describe('runtime configuration validation', () => {
  it('preserves own prototype-like keys and falsy JSON values', () => {
    const values = JSON.parse('{"__proto__":{"polluted":true},"constructor":false,"toString":0,"empty":"","nil":null}');
    const parsed = serverConfigSchema.parse(values);
    expect(parsed).toEqual(values);
    expect(Object.hasOwn(parsed, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
  });

  it('rejects non-JSON, non-finite and excessively deep values including nested numbers', () => {
    for (const value of [undefined, NaN, Infinity, -Infinity, new Date(), () => {}, { nested: [Infinity] }]) {
      expect(isServerConfigJson(value)).toBe(false);
      expect(serverConfigSchema.safeParse({ value }).success).toBe(false);
    }
    let value: unknown = null;
    for (let depth = 0; depth < SERVER_CONFIG_MAX_DEPTH; depth++) value = [value];
    expect(isServerConfigJson(value)).toBe(true);
    expect(isServerConfigJson([value])).toBe(false);
    expect(serverConfigSchema.safeParse([]).success).toBe(false);
    expect(serverConfigSchema.safeParse(null).success).toBe(false);
  });

  it('validates only supplied changed declared values and leaves legacy values untouched', () => {
    const fields = [
      { key: 'port', type: 'number' as const }, { key: 'enabled', type: 'boolean' as const },
      { key: 'title', type: 'text' as const }, { key: 'extra', type: 'json' as const },
    ];
    const previous = { port: 'legacy', enabled: { b: 2, a: 1 }, unknown: ['retained'] };
    const values = { ...previous, enabled: { a: 1, b: 2 }, title: '', extra: null };
    const snapshot = structuredClone(values);
    expect(() => validateServerConfigValues(values, fields, previous)).not.toThrow();
    expect(values).toEqual(snapshot);
    expect(() => validateServerConfigValues({ port: 'different' }, fields, previous)).toThrow();
    expect(() => validateServerConfigValues({ port: 'legacy' }, fields)).toThrow();
    expect(() => validateServerConfigValues({ port: 0, enabled: false, title: '', extra: null }, fields)).not.toThrow();
    expect(() => validateServerConfigValues({ unknown: 'anything' }, fields)).not.toThrow();
    expect(() => validateServerConfigValues(undefined, fields, previous)).not.toThrow();
    expect(previous).toEqual({ port: 'legacy', enabled: { b: 2, a: 1 }, unknown: ['retained'] });
  });

  it('does not mistake inherited properties for supplied values or previous own values', () => {
    const fields = [{ key: 'constructor', type: 'number' as const }];
    expect(() => validateServerConfigValues({}, fields)).not.toThrow();
    expect(() => validateServerConfigValues({ constructor: 'bad' }, fields, {})).toThrow();
    expect(() => validateServerConfigValues({ constructor: 0 }, fields, {})).not.toThrow();
  });
});
