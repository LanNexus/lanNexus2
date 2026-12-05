import { expect, test } from 'bun:test';
import {
  configFingerprint, configTypeOptions, formatConfigValue, parseConfigValue, resolveConfigFields, validateConfigFields,
} from '../src/utils/server-config';

test('legacy inference distinguishes JSON null and falsy primitive types from explicit no fields', () => {
  const config = { text: '', number: 0, bool: false, nil: null, array: [] };
  expect(resolveConfigFields(null, config)).toEqual([
    { key: 'text', type: 'text' }, { key: 'number', type: 'number' },
    { key: 'bool', type: 'boolean' }, { key: 'nil', type: 'json' }, { key: 'array', type: 'json' },
  ]);
  expect(resolveConfigFields([], config)).toEqual([]);
});

test('exact keys including prototype-like names are valid while duplicate and blank keys are not', () => {
  expect(validateConfigFields(['__proto__', 'constructor', 'toString', ' port ', 'port']
    .map((key) => ({ key, type: 'text' })))).toEqual({});
  const errors = validateConfigFields(['a', 'a', '  '].map((key) => ({ key, type: 'text' })));
  expect(Object.keys(errors)).toEqual(['1', '2']);
});

test.each(['', ' ', '\t\n'])('text editor rejects blank mandatory value %p', (raw) => {
  expect(parseConfigValue('text', raw).error).toBeTruthy();
});

test('typed parsing preserves nonblank text whitespace, zero, false and JSON null', () => {
  expect(parseConfigValue('text', '  exact  ')).toEqual({ value: '  exact  ' });
  expect(parseConfigValue('number', '0')).toEqual({ value: 0 });
  expect(parseConfigValue('number', ' -2E-3 ')).toEqual({ value: -0.002 });
  expect(parseConfigValue('boolean', 'false')).toEqual({ value: false });
  expect(parseConfigValue('json', 'null')).toEqual({ value: null });
  expect(parseConfigValue('json', '[false,0,"",null]')).toEqual({ value: [false, 0, '', null] });
});

test('library-file values must match one of the attached-file URL options', () => {
  const url = 'http://lan.example/api/v1/library-files/7/download';
  const options = [{ name: 'Tools', value: url }];
  expect(parseConfigValue('library-file', url, options)).toEqual({ value: url });
  expect(parseConfigValue('library-file', 'http://other.example/file.zip', options).error).toBeTruthy();
  expect(configTypeOptions.some(option => option.value === 'library-file')).toBe(true);
});

test.each(['', ' ', 'NaN', 'Infinity', '-Infinity', '1e309', '0x10', '01', '+1', '.5', '1.', '1,000'])(
  'number editor rejects %p instead of converting it to zero or null', (value) => {
    expect(parseConfigValue('number', value).error).toBeTruthy();
  },
);

test.each(['', '0', '1', 'False', ' true '])('boolean editor requires explicit true or false (%p)', (value) => {
  expect(parseConfigValue('boolean', value).error).toBeTruthy();
});

test.each(['', '{broken}', '{"a":1,}', 'undefined', 'NaN', '1e309', '{"a":[{"overflow":-1e309}]}'])(
  'advanced editor rejects malformed or non-finite JSON %p', (value) => {
    expect(parseConfigValue('json', value).error).toBeTruthy();
  },
);

test('advanced editor bounds depth and retains prototype-like own keys safely', () => {
  expect(parseConfigValue('json', '['.repeat(100) + '0' + ']'.repeat(100)).error).toBeTruthy();
  const parsed = parseConfigValue('json', '{"__proto__":{"polluted":true},"constructor":false}');
  expect(parsed.error).toBeUndefined();
  expect(Object.hasOwn(parsed.value as object, '__proto__')).toBe(true);
  expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
});

test('formatting exposes mismatched legacy values without silently coercing them', () => {
  expect(formatConfigValue('text', false)).toBe('false');
  expect(formatConfigValue('number', '42')).toBe('"42"');
  expect(formatConfigValue('text', '')).toBe('');
  expect(formatConfigValue('json', null)).toBe('null');
});

test('config comparison ignores object ordering but distinguishes missing and falsy values', () => {
  expect(configFingerprint({ a: { c: 1, b: 2 }, z: [false, 0] }))
    .toBe(configFingerprint({ z: [false, 0], a: { b: 2, c: 1 } }));
  const variants = [{}, { value: false }, { value: 0 }, { value: '' }, { value: null }];
  expect(new Set(variants.map(configFingerprint)).size).toBe(variants.length);
  expect(configFingerprint([1, 2])).not.toBe(configFingerprint([2, 1]));
});
