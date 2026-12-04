import { expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import { defineComponent, ref } from 'vue';

const source = await Bun.file(new URL('../src/components/ServerScriptReview.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'script-review', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content).replace(/^import .*? from .*?;?\s*$/gm, '');

function harness(fail = false) {
  const item = { operation: 'install', script: 'custom', workspace: {}, revision: 'revision', references: [{ blockId: 'file', kind: 'library', value: '7' }], needsReview: true, generatedScript: '', overwriteRequired: true };
  const review = { sourceRepoId: 3, files: [{ id: 8, name: 'Tools', originalFilename: 'tools.zip' }], configs: [], operations: [item] };
  const requests: unknown[] = [];
  const events: unknown[][] = [];
  const component = new Function('_defineComponent', 'ref', 'onMounted', 'onUnmounted', 'getServerScriptReview', 'repairServerScript', `${javascript}\nreturn component;`)(
    defineComponent, ref, () => {}, () => {}, async () => review,
    async (_id: number, input: unknown) => { requests.push(input); if (fail) throw { response: { status: 409 } }; return { operation: 'install', script: 'generated', workspace: {} }; },
  );
  const state = component.setup({ serverId: 1, disabled: false, beforeRepair: () => true }, { expose() {}, emit: (...args: unknown[]) => events.push(args) });
  return { state, item, requests, events };
}

test('repair submits explicit per-block selection and overwrite acknowledgement', async () => {
  const { state, item, requests, events } = harness();
  await state.refresh();
  state.selections.value['install:file'] = '8';
  state.acknowledgements.value.install = true;
  await state.repair(item);
  expect(requests).toEqual([{ operation: 'install', revision: 'revision', mappings: [{ blockId: 'file', value: '8' }], acknowledgeOverwrite: true }]);
  expect(events.some(event => event[0] === 'repaired' && (event[1] as { script: string }).script === 'generated')).toBe(true);
});

test('a conflict keeps the draft and requires a refresh', async () => {
  const { state, item, events } = harness(true);
  await state.refresh();
  state.selections.value['install:file'] = '8';
  await state.repair(item);
  expect(state.error.value).toContain('Refresh review');
  expect(state.selections.value['install:file']).toBe('8');
  expect(events.some(event => event[0] === 'repaired')).toBe(false);
});