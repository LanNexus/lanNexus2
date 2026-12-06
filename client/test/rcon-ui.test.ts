import { expect, test } from 'bun:test';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, nextTick, reactive, ref } from 'vue';
import { parseMinecraftFormatting } from '../src/utils/minecraft-format';

async function component(name: string, deps: Record<string, unknown>, props: Record<string, unknown>, emit = (..._args: unknown[]) => {}) {
  const source = await Bun.file(new URL(`../src/components/${name}.vue`, import.meta.url)).text();
  const { descriptor } = parse(source);
  const compiled = compileScript(descriptor, { id: name, genDefaultAs: 'component' });
  const template = compileTemplate({ id: name, filename: `${name}.vue`, source: descriptor.template!.content, compilerOptions: { bindingMetadata: compiled.bindings, isTS: true } });
  expect(template.errors).toEqual([]);
  const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content).replace(/^import .*? from .*?;?\s*$/gm, '');
  const bindings = { _defineComponent: defineComponent, computed, ref, nextTick, onMounted: () => {}, onUnmounted: () => {}, parseMinecraftFormatting, ...deps };
  const instance = new Function(...Object.keys(bindings), `${javascript}\nreturn component;`)(...Object.values(bindings));
  return instance.setup(props, { expose() {}, emit });
}

test('RCON settings preserve saved passwords unless explicitly replaced or cleared', async () => {
  const requests: unknown[] = [];
  const saved = { protocol: 'source-minecraft', port: 27015, hasPassword: true, protocols: [{ id: 'source-minecraft', label: 'Source / Minecraft' }] };
  const state = await component('RconSettings', {
    getRconSettings: async () => saved,
    updateRconSettings: async (_id: number, input: unknown) => { requests.push(input); return saved; },
    deleteRconSettings: async () => {},
  }, { serverId: 7 });
  await state.load();
  expect(state.password.value).toBe('');
  await state.save();
  expect(requests[0]).toEqual({ protocol: 'source-minecraft', port: 27015 });
  state.password.value = 'replacement';
  await state.save();
  expect(requests[1]).toEqual({ protocol: 'source-minecraft', port: 27015, password: 'replacement' });
  expect(state.password.value).toBe('');
  state.clearPassword.value = true;
  await state.save();
  expect(requests[2]).toEqual({ protocol: 'source-minecraft', port: 27015, password: null });
});

test('RCON settings notify the console only after successful changes', async () => {
  const events: unknown[][] = [];
  let fail = false;
  const saved = { protocol: 'source-minecraft', port: 27015, hasPassword: true, protocols: [{ id: 'source-minecraft', label: 'Source / Minecraft' }] };
  const state = await component('RconSettings', {
    getRconSettings: async () => saved,
    updateRconSettings: async () => { if (fail) throw new Error('failed'); return saved; },
    deleteRconSettings: async () => { if (fail) throw new Error('failed'); },
    confirm: () => true,
  }, { serverId: 7 }, (...args) => { events.push(args); });
  await state.load();
  await state.save();
  fail = true;
  await state.save();
  await state.remove();
  expect(events).toEqual([['changed', 7]]);
  fail = false;
  await state.remove();
  expect(events).toEqual([['changed', 7], ['changed', 7]]);
});

test('newer RCON status refresh wins without clearing console history', async () => {
  let resolveFirst!: (value: { configured: boolean }) => void;
  const first = new Promise<{ configured: boolean }>((resolve) => { resolveFirst = resolve; });
  let calls = 0;
  const state = await component('RconConsole', {
    RefreshCw: {}, Send: {}, Trash2: {},
    getRconStatus: () => ++calls === 1 ? first : Promise.resolve({ configured: true }),
    sendRconCommand: async () => ({ output: 'ok' }),
  }, { server: reactive({ id: 7, status: 'running', agent: { status: 'online' } }), isAdmin: true });
  state.entries.value = [{ command: 'list', output: 'previous' }];
  state.command.value = 'draft';
  const oldRefresh = state.refresh();
  await state.refresh();
  resolveFirst({ configured: false });
  await oldRefresh;
  expect(state.configured.value).toBe(true);
  expect(state.entries.value).toEqual([{ command: 'list', output: 'previous' }]);
  expect(state.command.value).toBe('draft');
});

test('RCON console sends only when ready and preserves uncertain drafts', async () => {
  const calls: string[] = [];
  let fail = false;
  const server = reactive({ id: 7, status: 'running', agent: { status: 'online' } });
  const state = await component('RconConsole', {
    RefreshCw: {}, Send: {}, Trash2: {}, getRconStatus: async () => ({ configured: true }),
    sendRconCommand: async (_id: number, command: string) => {
      calls.push(command);
      if (fail) throw new Error('network');
      return { output: 'ok' };
    },
  }, { server, isAdmin: false });
  await state.refresh();
  state.command.value = 'list';
  await state.send();
  expect(state.entries.value).toEqual([{ command: 'list', output: 'ok' }]);
  expect(state.command.value).toBe('');
  fail = true;
  state.command.value = 'restart';
  await state.send();
  expect(state.command.value).toBe('restart');
  expect(state.error.value).toContain('may have run');
  server.status = 'stopped';
  await state.send();
  expect(calls).toEqual(['list', 'restart']);
});

test('RCON console formats responses without changing sent commands or raw output', async () => {
  const calls: string[] = [];
  const state = await component('RconConsole', {
    RefreshCw: {}, Send: {}, Trash2: {}, getRconStatus: async () => ({ configured: true }),
    sendRconCommand: async (_id: number, command: string) => {
      calls.push(command);
      return { output: '\u00a77\u00a76Gold <text>\u00a7r plain' };
    },
  }, { server: reactive({ id: 7, status: 'running', agent: { status: 'online' } }), isAdmin: false });
  await state.refresh();
  state.command.value = 'say \u00a76hello';
  await state.send();
  expect(calls).toEqual(['say \u00a76hello']);
  expect(state.entries.value[0].output).toBe('\u00a77\u00a76Gold <text>\u00a7r plain');
  expect(state.formattedEntries.value[0].segments).toEqual([
    { text: 'Gold <text>', color: '#ffaa00' },
    { text: ' plain' },
  ]);
});

test('RCON command history recalls attempted commands and restores the current draft', async () => {
  let fail = false;
  const state = await component('RconConsole', {
    RefreshCw: {}, Send: {}, Trash2: {}, getRconStatus: async () => ({ configured: true }),
    sendRconCommand: async () => {
      if (fail) throw new Error('network');
      return { output: 'ok' };
    },
  }, { server: reactive({ id: 7, status: 'running', agent: { status: 'online' } }), isAdmin: false });
  const arrow = (key: string, modifiers: Record<string, boolean> = {}) => {
    let prevented = false;
    state.navigateHistory({ key, ...modifiers, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  await state.refresh();
  expect(arrow('ArrowUp')).toBe(false);
  for (const text of ['list', 'status']) {
    state.command.value = text;
    await state.send();
  }
  fail = true;
  state.command.value = 'restart';
  await state.send();
  expect(state.command.value).toBe('restart');
  state.command.value = 'unfinished';
  expect(arrow('ArrowUp')).toBe(true);
  expect(state.command.value).toBe('restart');
  arrow('ArrowUp');
  expect(state.command.value).toBe('status');
  arrow('ArrowUp');
  arrow('ArrowUp');
  expect(state.command.value).toBe('list');
  arrow('ArrowDown');
  expect(state.command.value).toBe('status');
  arrow('ArrowDown');
  expect(state.command.value).toBe('restart');
  arrow('ArrowDown');
  expect(state.command.value).toBe('unfinished');
  expect(arrow('ArrowDown')).toBe(false);
  expect(arrow('ArrowUp', { shiftKey: true })).toBe(false);
  expect(state.command.value).toBe('unfinished');
});

test('console and settings are mounted only for the intended server roles', async () => {
  const detail = await Bun.file(new URL('../src/views/ServerDetailView.vue', import.meta.url)).text();
  const form = await Bun.file(new URL('../src/views/ServerFormView.vue', import.meta.url)).text();
  expect(detail).toContain('v-if="showStaffDetails && server.id === parseId()"');
  expect(detail).toContain('<RconSettings v-if="isAdmin && server.id === parseId()"');
  expect(form).not.toContain('<RconSettings');
});