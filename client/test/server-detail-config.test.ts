import { expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, effectScope, nextTick, reactive, ref, watch } from 'vue';
import { configFingerprint, formatConfigValue, parseConfigValue, resolveConfigFields } from '../src/utils/server-config';
import type { ServerConfigField } from '../src/api/servers';
import type { LibraryFileAttachment } from '../src/api/library-files';

// Exercise the actual Detail editor, including Vue's synchronous prop watcher.
const source = await Bun.file(new URL('../src/components/ServerConfiguration.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'server-detail-config', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');

function editor(config: Record<string, unknown> | null, fields: ServerConfigField[] | null, responseDelay?: Promise<void>, attachedLibraryFiles: LibraryFileAttachment[] = []) {
  const props = reactive({
    server: { id: 7, serverConfig: config, serverConfigFields: fields, status: 'stopped', agentId: null as number | null },
    attachedLibraryFiles,
    canUseRestrictedLibraryFiles: false,
  });
  const updates: { id: number; payload: Record<string, unknown> }[] = [];
  const restarts: number[] = [];
  let fail = false;
  let restartFail = false;
  const component = new Function(
    '_defineComponent', 'computed', 'nextTick', 'ref', 'watch', 'useServersStore', 'FormField', 'api', 'window',
    'configFingerprint', 'formatConfigValue', 'parseConfigValue', 'resolveConfigFields',
    `${javascript}\nreturn component;`,
  )(
    defineComponent, computed, nextTick, ref, watch,
    () => ({ async updateServerConfiguration(id: number, serverConfig: Record<string, unknown>) {
      if (fail) throw new Error('Network unavailable');
      updates.push({ id, payload: JSON.parse(JSON.stringify({ serverConfig })) });
      if (responseDelay) await responseDelay;
      // The real store replaces current with the PATCH response (or a WS echo).
      props.server = { ...props.server, serverConfig };
    }, async restartServer(id: number) {
      if (restartFail) throw new Error('Restart unavailable');
      restarts.push(id);
    } }), {}, { defaults: { baseURL: '/api/v1' } }, { location: { origin: 'http://lan.example' } },
    configFingerprint, formatConfigValue, parseConfigValue, resolveConfigFields,
  );
  const scope = effectScope();
  const state = scope.run(() => component.setup(props, { expose() {} }));
  const row = (key: string) => state.rows.value.find((entry: { key: string }) => entry.key === key);
  return { props, state, updates, restarts, row, scope, fail(value: boolean) { fail = value; }, failRestart(value: boolean) { restartFail = value; } };
}

test('dropdown selections keep typed values distinct and replace an obsolete choice only when selected', async () => {
  const form = editor({ Mode: 'obsolete' }, [{ key: 'Mode', type: 'dropdown', options: [
    { name: 'Numeric mode', value: 0 }, { name: 'Text mode', value: '0' }, { name: 'Off', value: false },
  ] }]);
  try {
    expect(form.state.validation.value[0].error).toBeTruthy();
    expect(form.state.dirty.value).toBe(false);
    for (const value of [0, '0', false]) {
      form.row('Mode').raw = formatConfigValue('dropdown', value);
      await form.state.save();
      expect(form.updates.at(-1)?.payload.serverConfig).toEqual({ Mode: value });
    }
  } finally { form.scope.stop(); }
});

test('library-file selector lists attached files and saves an absolute download URL', async () => {
  const file: LibraryFileAttachment = {
    id: 7, name: 'Tools', description: 'Utilities', originalFilename: 'tools.zip', os: 'any', size: 12,
  };
  const url = 'http://lan.example/api/v1/library-files/7/download';
  const form = editor({}, [{ key: 'tools', type: 'library-file' }], undefined, [file]);
  try {
    expect(form.state.fieldOptions(form.row('tools'))).toEqual([
      { value: '', label: 'Choose a library file' },
      { value: url, label: 'Tools (tools.zip)' },
    ]);
    form.row('tools').raw = url;
    await form.state.save();
    expect(form.updates.at(-1)?.payload.serverConfig).toEqual({ tools: url });
  } finally { form.scope.stop(); }
});

test('library-file selector keeps a missing attachment unavailable instead of substituting another file', () => {
  const form = editor({ tools: 'http://source.example/api/v1/library-files/99/download' },
    [{ key: 'tools', type: 'library-file' }], undefined, []);
  try {
    expect(form.state.fieldOptions(form.row('tools'))).toEqual([{ value: '', label: 'Choose a library file' }]);
    expect(form.state.validation.value[0].error).toBeTruthy();
  } finally { form.scope.stop(); }
});

test('Detail saves every declared value including unchanged values and preserves undeclared keys', async () => {
  const form = editor({ retained: { nested: [false, null] }, unchanged: 123 }, [
    { key: 'text', type: 'text' }, { key: 'number', type: 'number' },
    { key: 'boolean', type: 'boolean' }, { key: 'json', type: 'json' }, { key: 'unchanged', type: 'number' },
  ]);
  try {
    for (const [key, raw] of [['text', '  exact  '], ['number', '0'], ['boolean', 'false'], ['json', 'null']]) {
      form.row(key!).raw = raw;
    }
    await form.state.save();
    expect(form.updates).toEqual([{ id: 7, payload: { serverConfig: {
      retained: { nested: [false, null] }, text: '  exact  ', number: 0, boolean: false, json: null, unchanged: 123,
    } } }]);
    expect(form.state.dirty.value).toBe(false);
    expect(form.state.conflict.value).toBe(false);
  } finally { form.scope.stop(); }
});

test('unchanged mismatched legacy values block saving another field until every field is corrected', async () => {
  const form = editor({ port: 'legacy', enabled: null, title: 'old' }, [
    { key: 'port', type: 'number' }, { key: 'enabled', type: 'boolean' }, { key: 'title', type: 'text' },
  ]);
  try {
    form.row('title').raw = 'new';
    await form.state.save();
    expect(form.updates).toHaveLength(0);
    expect(form.state.validation.value[0].error).toBeTruthy();
    expect(form.state.validation.value[1].error).toBeTruthy();
    expect(form.row('title').raw).toBe('new');
    form.row('port').raw = '0';
    form.row('enabled').raw = 'false';
    await form.state.save();
    expect(form.updates[0]?.payload.serverConfig).toEqual({ port: 0, enabled: false, title: 'new' });
  } finally { form.scope.stop(); }
});

test('missing fields enable Save without edits and a missing boolean stays blank rather than false', async () => {
  const form = editor({ retained: 42 }, [
    { key: 'enabled', type: 'boolean' }, { key: 'port', type: 'number' },
    { key: 'advanced', type: 'json' }, { key: 'title', type: 'text' },
  ]);
  try {
    expect(form.state.dirty.value).toBe(false);
    expect(form.state.canSave.value).toBe(true);
    expect(form.row('enabled').raw).toBe('');
    await form.state.save();
    expect(form.updates).toHaveLength(0);
    expect(form.state.validation.value.every((result: { error?: string }) => result.error)).toBe(true);
    form.row('enabled').raw = 'false';
    form.row('port').raw = '0';
    form.row('advanced').raw = 'null';
    form.row('title').raw = 'valid';
    await form.state.save();
    expect(form.updates[0]?.payload.serverConfig).toEqual({ retained: 42, enabled: false, port: 0, advanced: null, title: 'valid' });
    expect(form.state.canSave.value).toBe(false);
    expect(form.state.saved.value).toBe(true);
  } finally { form.scope.stop(); }
});

test.each(['', '  \t\n'])('unchanged blank text %p blocks saving a changed field and preserves both drafts', async (blank) => {
  const form = editor({ title: blank, port: 1 }, [
    { key: 'title', type: 'text' }, { key: 'port', type: 'number' },
  ]);
  try {
    form.row('port').raw = '2';
    await form.state.save();
    expect(form.updates).toHaveLength(0);
    expect(form.state.validation.value[0].error).toBeTruthy();
    expect(form.row('title').raw).toBe(blank);
    expect(form.row('port').raw).toBe('2');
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

test('inherited prototype names do not count as saved mandatory values', async () => {
  const form = editor({}, [
    { key: '__proto__', type: 'json' }, { key: 'constructor', type: 'boolean' }, { key: 'toString', type: 'text' },
  ]);
  try {
    expect(form.state.canSave.value).toBe(true);
    expect(form.state.rows.value.map((row: { raw: string }) => row.raw)).toEqual(['', '', '']);
    await form.state.save();
    expect(form.updates).toHaveLength(0);
    form.row('__proto__').raw = 'null';
    form.row('constructor').raw = 'false';
    form.row('toString').raw = '  exact  ';
    await form.state.save();
    const saved = form.updates[0]?.payload.serverConfig as Record<string, unknown>;
    expect(saved).toEqual(JSON.parse('{"__proto__":null,"constructor":false,"toString":"  exact  "}'));
    for (const key of ['__proto__', 'constructor', 'toString']) expect(Object.hasOwn(saved, key)).toBe(true);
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

test('saving a running assigned server opens a restart modal; declining or stopping skips it', async () => {
  const form = editor({ title: 'old' }, [{ key: 'title', type: 'text' }]);
  try {
    form.props.server = { ...form.props.server, status: 'running', agentId: 3 };
    form.row('title').raw = 'new';
    await form.state.save();
    expect(form.state.saved.value).toBe(true);
    expect(form.state.restartPrompt.value).toBe(true);
    expect(form.restarts).toEqual([]);
    await form.state.confirmRestart();
    expect(form.restarts).toEqual([7]);
    expect(form.state.restartPrompt.value).toBe(false);

    form.row('title').raw = 'newer';
    await form.state.save();
    expect(form.state.restartPrompt.value).toBe(true);
    form.state.dismissRestart();
    expect(form.state.restartPrompt.value).toBe(false);
    expect(form.restarts).toEqual([7]);

    form.props.server = { ...form.props.server, status: 'stopped' };
    form.row('title').raw = 'stopped edit';
    await form.state.save();
    expect(form.state.restartPrompt.value).toBe(false);
    expect(form.restarts).toEqual([7]);
  } finally { form.scope.stop(); }
});

test('a failed restart after saving keeps the saved configuration and reports the failure', async () => {
  const form = editor({ title: 'old' }, [{ key: 'title', type: 'text' }]);
  try {
    form.props.server = { ...form.props.server, status: 'running', agentId: 3 };
    form.failRestart(true);
    form.row('title').raw = 'new';
    await form.state.save();
    expect(form.state.restartPrompt.value).toBe(true);
    await form.state.confirmRestart();
    expect(form.updates).toHaveLength(1);
    expect(form.state.saved.value).toBe(true);
    expect(form.state.dirty.value).toBe(false);
    expect(form.state.restartPrompt.value).toBe(false);
    expect(form.state.error.value).toContain('restart');
  } finally { form.scope.stop(); }
});

test('an external update during PATCH preserves the draft and requires reset even after PATCH succeeds', async () => {
  let release!: () => void;
  const responseDelay = new Promise<void>((resolve) => { release = resolve; });
  const form = editor({ title: 'old' }, [{ key: 'title', type: 'text' }], responseDelay);
  try {
    form.row('title').raw = '  my draft  ';
    const pending = form.state.save();
    expect(form.state.saving.value).toBe(true);
    form.props.server.serverConfig = { title: 'external' };
    expect(form.state.conflict.value).toBe(true);
    release();
    await pending;
    expect(form.row('title').raw).toBe('  my draft  ');
    expect(form.state.conflict.value).toBe(true);
    expect(form.state.saved.value).toBe(false);
    await form.state.save();
    expect(form.updates).toHaveLength(1);
    form.state.reset();
    expect(form.state.conflict.value).toBe(false);
    expect(form.state.dirty.value).toBe(false);
  } finally { release(); form.scope.stop(); }
});
