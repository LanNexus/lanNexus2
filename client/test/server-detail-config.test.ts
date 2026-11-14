import { expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, effectScope, nextTick, reactive, ref, watch } from 'vue';
import { configFingerprint, formatConfigValue, parseConfigValue, resolveConfigFields } from '../src/utils/server-config';
import type { ServerConfigField } from '../src/api/servers';

// Exercise the actual Detail editor, including Vue's synchronous prop watcher.
const source = await Bun.file(new URL('../src/components/ServerConfiguration.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'server-detail-config', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');

function editor(config: Record<string, unknown> | null, fields: ServerConfigField[] | null) {
  const props = reactive({ server: { id: 7, serverConfig: config, serverConfigFields: fields, status: 'stopped' } });
  const updates: { id: number; payload: Record<string, unknown> }[] = [];
  let fail = false;
  const component = new Function(
    '_defineComponent', 'computed', 'nextTick', 'ref', 'watch', 'useServersStore', 'FormField',
    'configFingerprint', 'formatConfigValue', 'parseConfigValue', 'resolveConfigFields',
    `${javascript}\nreturn component;`,
  )(
    defineComponent, computed, nextTick, ref, watch,
    () => ({ async updateServer(id: number, payload: { serverConfig: Record<string, unknown> }) {
      if (fail) throw new Error('Network unavailable');
      updates.push({ id, payload: JSON.parse(JSON.stringify(payload)) });
      // The real store replaces current with the PATCH response (or a WS echo).
      props.server = { ...props.server, serverConfig: payload.serverConfig };
    } }), {}, configFingerprint, formatConfigValue, parseConfigValue, resolveConfigFields,
  );
  const scope = effectScope();
  const state = scope.run(() => component.setup(props, { expose() {} }));
  const row = (key: string) => state.rows.value.find((entry: { key: string }) => entry.key === key);
  return { props, state, updates, row, scope, fail(value: boolean) { fail = value; } };
}

test('Detail saves typed values only, preserves undeclared keys and distinguishes unset from falsy values', async () => {
  const form = editor({ retained: { nested: [false, null] }, remove: 123 }, [
    { key: 'text', type: 'text' }, { key: 'number', type: 'number' },
    { key: 'boolean', type: 'boolean' }, { key: 'json', type: 'json' }, { key: 'remove', type: 'number' },
  ]);
  try {
    expect(form.row('text').set).toBe(false);
    for (const [key, raw] of [['text', ''], ['number', '0'], ['boolean', 'false'], ['json', 'null']]) {
      Object.assign(form.row(key!), { set: true, raw });
    }
    form.row('remove').set = false;
    await form.state.save();
    expect(form.updates).toEqual([{ id: 7, payload: { serverConfig: {
      retained: { nested: [false, null] }, text: '', number: 0, boolean: false, json: null,
    } } }]);
    expect(form.state.dirty.value).toBe(false);
    expect(form.state.conflict.value).toBe(false);
  } finally { form.scope.stop(); }
});

test('unchanged mismatched legacy values survive edits to another field without coercion', async () => {
  const form = editor({ port: 'legacy', enabled: null, title: 'old' }, [
    { key: 'port', type: 'number' }, { key: 'enabled', type: 'boolean' }, { key: 'title', type: 'text' },
  ]);
  try {
    form.row('title').raw = 'new';
    await form.state.save();
    expect(form.updates[0]?.payload.serverConfig).toEqual({ port: 'legacy', enabled: null, title: 'new' });
  } finally { form.scope.stop(); }
});

test('prototype-like declared and undeclared keys remain own properties when saving', async () => {
  const values = JSON.parse('{"__proto__":{"polluted":true},"constructor":false,"toString":"old"}');
  const form = editor(values, [{ key: 'toString', type: 'text' }, { key: '__proto__', type: 'json' }]);
  try {
    form.row('toString').raw = 'new';
    form.row('__proto__').raw = '{"changed":true}';
    await form.state.save();
    const saved = form.updates[0]?.payload.serverConfig as Record<string, unknown>;
    expect(saved).toEqual(JSON.parse('{"__proto__":{"changed":true},"constructor":false,"toString":"new"}'));
    expect(Object.hasOwn(saved, '__proto__')).toBe(true);
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
  } finally { form.scope.stop(); }
});

test.each(['1e309', '{broken}', '{"nested":[1e309]}', '['.repeat(100) + '0' + ']'.repeat(100)])(
  'invalid advanced value %p blocks PATCH and keeps the draft', async (raw) => {
    const form = editor({ advanced: null }, [{ key: 'advanced', type: 'json' }]);
    try {
      form.row('advanced').raw = raw;
      await form.state.save();
      expect(form.updates).toHaveLength(0);
      expect(form.state.validation.value[0].error).toBeTruthy();
      expect(form.row('advanced').raw).toBe(raw);
    } finally { form.scope.stop(); }
  },
);

test('status-only WS replacements keep dirty edits; external value changes block saving until reset', async () => {
  const form = editor({ title: 'old', extra: { a: 1, b: 2 } }, [{ key: 'title', type: 'text' }]);
  try {
    form.row('title').raw = 'my draft';
    form.props.server = { ...form.props.server, status: 'running', serverConfig: { extra: { b: 2, a: 1 }, title: 'old' } };
    await nextTick();
    expect(form.row('title').raw).toBe('my draft');
    expect(form.state.conflict.value).toBe(false);
    form.props.server = { ...form.props.server, serverConfig: { title: 'external' } };
    expect(form.state.conflict.value).toBe(true);
    expect(form.row('title').raw).toBe('my draft');
    await form.state.save();
    expect(form.updates).toHaveLength(0);
    form.state.reset();
    expect(form.row('title').raw).toBe('external');
    expect(form.state.dirty.value).toBe(false);
    expect(form.state.conflict.value).toBe(false);
  } finally { form.scope.stop(); }
});

test('external definition changes conflict with edits while clean drafts reload automatically', async () => {
  const form = editor({ title: 'old' }, [{ key: 'title', type: 'text' }]);
  try {
    form.props.server.serverConfig = { title: 'fresh' };
    expect(form.row('title').raw).toBe('fresh');
    form.row('title').raw = 'draft';
    form.props.server.serverConfigFields = [];
    expect(form.state.conflict.value).toBe(true);
    await form.state.save();
    expect(form.updates).toHaveLength(0);
    form.state.reset();
    expect(form.state.rows.value).toEqual([]);
    expect(form.state.undeclaredCount.value).toBe(1);
  } finally { form.scope.stop(); }
});

test('failed PATCH retains edits for retry and matching save echoes do not produce conflicts', async () => {
  const form = editor({ title: 'old' }, [{ key: 'title', type: 'text' }]);
  try {
    form.row('title').raw = 'draft';
    form.fail(true);
    await form.state.save();
    expect(form.state.error.value).toBeTruthy();
    expect(form.row('title').raw).toBe('draft');
    expect(form.state.dirty.value).toBe(true);
    form.fail(false);
    await form.state.save();
    expect(form.updates[0]?.payload).toEqual({ serverConfig: { title: 'draft' } });
    expect(form.state.conflict.value).toBe(false);
    expect(form.state.dirty.value).toBe(false);
  } finally { form.scope.stop(); }
});
