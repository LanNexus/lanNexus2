import { expect, test } from 'bun:test';
import { parse, compileTemplate } from '@vue/compiler-sfc';
import { ref } from 'vue';

test('log messages retain whitespace and are escaped text, not HTML', async () => {
  const filename = new URL('../src/components/AgentLogs.vue', import.meta.url).pathname;
  const source = await Bun.file(filename).text();
  const { descriptor } = parse(source);
  const result = compileTemplate({ source: descriptor.template!.content, filename, id: 'agent-logs' });
  expect(result.errors).toEqual([]);
  expect(result.code).toContain('whitespace-pre-wrap');
  expect(result.code).toContain('overflow-wrap:anywhere');
  expect(result.code).toMatch(/_toDisplayString\([^)]*log\.message\)/);
  expect(result.code).not.toContain('innerHTML');
});

test.each(['unmount', 'agent change'])('Add Log completion after %s cannot fetch the old context', async (transition) => {
  const filename = new URL('../src/components/AgentLogs.vue', import.meta.url).pathname;
  const { descriptor } = parse(await Bun.file(filename).text());
  // Execute the actual setup logic with lifecycle hooks captured by the harness.
  // No DOM is needed to exercise the asynchronous component continuation.
  const source = descriptor.scriptSetup!.content.replace(/^import .*$/gm, '');
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(source);
  let unmount!: () => void;
  let agentChange!: () => void;
  let finish!: () => void;
  let fetches = 0;
  const props = { agentId: 1 };
  const store = {
    logsAgentId: 1,
    fetchLogs: async () => { ++fetches; },
    addLog: () => new Promise<void>((resolve) => { finish = resolve; }),
    clearLogs: () => {},
    setLogsLevel: () => {},
  };
  const setup = new Function('ref', 'watch', 'onMounted', 'onUnmounted',
    'storeToRefs', 'useAgentsStore', 'defineProps',
    `${js}\nreturn { handleAdd, newMessage, currentPage };`);
  const component = setup(ref, (_source: unknown, callback: () => void) => { agentChange = callback; },
    () => {}, (callback: () => void) => { unmount = callback; },
    () => ({ logsLevel: ref('') }), () => store, () => props);
  component.newMessage.value = 'A manual note';
  const pending = component.handleAdd();
  if (transition === 'unmount') unmount();
  else {
    props.agentId = 2;
    store.logsAgentId = 2;
    agentChange();
    // The new context legitimately loads once; ignore that request.
    fetches = 0;
  }
  finish();
  await pending;
  expect(fetches).toBe(0);
});
