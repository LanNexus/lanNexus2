import { describe, expect, it } from 'bun:test';
import { mergeServerConfig } from './servers.config-merge';
import type { ServerConfigField } from './servers.config';

describe('mergeServerConfig', () => {
  it('distinguishes inferred null definitions from explicit empty definitions on both sides', () => {
    const inferred = mergeServerConfig(
      { fields: null, values: { port: 1 } },
      { fields: null, values: { port: 2, enabled: false } },
    );
    expect(inferred.fields).toEqual([{ key: 'port', type: 'number' }, { key: 'enabled', type: 'boolean' }]);
    expect(inferred.values).toEqual({ port: 1, enabled: false });
    expect(inferred.addedFieldKeys).toEqual(['enabled']);
    const empty = mergeServerConfig({ fields: [], values: { port: 1 } }, { fields: [], values: { other: 2 } });
    expect(empty.fields).toEqual([]);
    expect(empty.values).toEqual({ port: 1 });
  });

  it('preserves local definitions, undeclared values, falsy values, and prototype-sensitive keys', () => {
    const localValues = JSON.parse('{"__proto__":false,"constructor":0,"toString":"","nil":null,"unrelated":{"x":1}}');
    const fields: ServerConfigField[] = [
      { key: '__proto__', type: 'boolean' }, { key: 'constructor', type: 'number' },
      { key: 'toString', type: 'text' }, { key: 'nil', type: 'json' },
      { key: 'new', type: 'text' }, { key: 'missing', type: 'boolean' },
    ];
    const incomingValues = JSON.parse('{"__proto__":true,"constructor":5,"toString":"changed","nil":1,"new":"ok","undeclared":"ignored"}');
    const result = mergeServerConfig({ fields: [], values: localValues }, { fields, values: incomingValues });
    expect(result.values).toEqual({ ...localValues, new: 'ok' });
    expect(Object.hasOwn(result.values, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(result.values)).toBe(Object.prototype);
    expect(result.addedFieldKeys).toEqual(fields.map((field) => field.key));
    expect(result.missingValueKeys).toEqual(['missing']);
    expect(Object.hasOwn(result.values, 'missing')).toBe(false);
    expect(result.conflicts).toEqual([]);
    (result.values.unrelated as { x: number }).x = 2;
    expect(localValues.unrelated.x).toBe(1);
  });

  it('reports changed definitions without overwriting local definitions or values', () => {
    const local: ServerConfigField[] = [{ key: 'mode', type: 'dropdown', options: [{ name: 'One', value: 1 }] }];
    const incoming: ServerConfigField[] = [{ key: 'mode', type: 'dropdown', options: [{ name: 'Two', value: 2 }] }];
    const result = mergeServerConfig({ fields: local, values: { mode: 1 } }, { fields: incoming, values: { mode: 2 } });
    expect(result.fields).toEqual(local);
    expect(result.values).toEqual({ mode: 1 });
    expect(result.conflicts).toEqual([{ key: 'mode', kind: 'definition', local: local[0]!, incoming: incoming[0]! }]);
    expect(result.addedFieldKeys).toEqual([]);
    expect(result.missingValueKeys).toEqual([]);
  });

  it('validates added definitions and newly associated local values and incoming defaults', () => {
    const fields: ServerConfigField[] = [
      { key: 'localBad', type: 'number' }, { key: 'badDefault', type: 'boolean' },
      { key: 'mode', type: 'dropdown', options: [{ name: 'Zero', value: 0 }] },
      { key: 'good', type: 'number' }, { key: 'invalid', type: 'dropdown', options: [] },
    ];
    const result = mergeServerConfig(
      { fields: [], values: { localBad: 'legacy' } },
      { fields, values: { localBad: 10, badDefault: 'no', mode: false, good: 0, invalid: 1 } },
    );
    expect(result.values).toEqual({ localBad: 'legacy', good: 0 });
    expect(result.addedFieldKeys).toEqual(['localBad', 'badDefault', 'mode', 'good']);
    expect(result.conflicts.map(({ key, kind }) => ({ key, kind }))).toEqual([
      { key: 'localBad', kind: 'invalid-value' }, { key: 'badDefault', kind: 'invalid-value' },
      { key: 'mode', kind: 'invalid-value' }, { key: 'invalid', kind: 'invalid-definition' },
    ]);
    expect(result.conflicts[0]).toEqual({ key: 'localBad', kind: 'invalid-value', source: 'local' });
    expect(result.missingValueKeys).toEqual(['badDefault', 'mode']);
  });

  it('flags library file values for downstream resolution without rewriting them', () => {
    const fields: ServerConfigField[] = [{ key: 'local', type: 'library-file' }, { key: 'remote', type: 'library-file' }, { key: 'missing', type: 'library-file' }];
    const result = mergeServerConfig({ fields: [], values: { local: 'local-url' } }, { fields, values: { local: 'remote-url', remote: 'source-url' } });
    expect(result.values).toEqual({ local: 'local-url', remote: 'source-url' });
    expect(result.libraryFileResolutions).toEqual([{ key: 'local', source: 'local' }, { key: 'remote', source: 'incoming' }]);
    expect(result.missingValueKeys).toEqual(['missing']);
  });

  it('flags previously declared local library files for retention', () => {
    const result = mergeServerConfig(
      { fields: [{ key: 'tools', type: 'library-file' }], values: { tools: 'local-url' } },
      { fields: [{ key: 'tools', type: 'library-file' }], values: { tools: 'remote-url' } },
    );
    expect(result.values).toEqual({ tools: 'local-url' });
    expect(result.libraryFileResolutions).toEqual([{ key: 'tools', source: 'local' }]);
  });

  it('copies own dangerous incoming keys and treats whitespace-distinct keys independently', () => {
    const incomingValues = JSON.parse('{"__proto__":{"x":1},"constructor":false,"toString":0,"key":"remote"," key ":"spaced"}');
    const fields: ServerConfigField[] = [
      { key: '__proto__', type: 'json' }, { key: 'constructor', type: 'boolean' },
      { key: 'toString', type: 'number' }, { key: 'key', type: 'text' }, { key: ' key ', type: 'text' },
    ];
    const result = mergeServerConfig(
      { fields: [{ key: 'key', type: 'text' }, { key: 'localMissing', type: 'text' }], values: { key: '' } },
      { fields, values: incomingValues },
    );
    expect(result.values).toEqual({ ...incomingValues, key: '' });
    expect(Object.getPrototypeOf(result.values)).toBe(Object.prototype);
    expect(Object.hasOwn(result.values, '__proto__')).toBe(true);
    expect(result.missingValueKeys).toEqual(['localMissing']);
    (result.values.__proto__ as { x: number }).x = 2;
    expect(incomingValues.__proto__.x).toBe(1);
  });

  it('rejects duplicate additions and additions over the field limit', () => {
    const fields: ServerConfigField[] = Array.from({ length: 99 }, (_, index) => ({ key: `key${index}`, type: 'text' }));
    const result = mergeServerConfig({ fields, values: {} }, { fields: [
      { key: 'extra', type: 'text' }, { key: 'extra', type: 'text' }, { key: 'overflow', type: 'text' },
    ], values: {} });
    expect(result.addedFieldKeys).toEqual(['extra']);
    expect(result.conflicts.map(({ key }) => key)).toEqual(['extra', 'overflow']);
  });
});