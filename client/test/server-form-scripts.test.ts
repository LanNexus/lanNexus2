import { expect, test } from 'bun:test';
import { compileScript, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, nextTick, ref, watch } from 'vue';
import { configFingerprint, configTypeOptions, resolveConfigFields, validateConfigFields } from '../src/utils/server-config';
import { formatBytes } from '../src/utils/format';
import { buildServerUpdatePayload, hasServerUpdateChanges, scriptOperations as serverScriptOperations } from '../src/utils/server-update-diff';

const source = await Bun.file(new URL('../src/views/ServerFormView.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'server-form-scripts', genDefaultAs: 'component' });
const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(compiled.content)
  .replace(/^import .*? from .*?;?\s*$/gm, '');
const operations = ['install', 'uninstall', 'play', 'stop', 'query'] as const;

function editor() {
  let payload: Record<string, unknown> = {};
  const component = new Function(
    '_defineComponent', 'ref', 'computed', 'onMounted', 'onUnmounted', 'watch', 'nextTick',
    'useRouter', 'useRoute', 'useServersStore', 'useAuthStore',
    'onBeforeRouteLeave', 'onBeforeRouteUpdate',
    'listGames', 'listAgents', 'PageLayout', 'FormField', 'RunScripts', 'LibraryFileAttachments', 'RconSettings', 'ServerScriptReview',
    'configTypeOptions', 'resolveConfigFields', 'validateConfigFields', 'configFingerprint', 'formatBytes',
    'buildServerUpdatePayload', 'hasServerUpdateChanges', 'scriptOperations',
    `${javascript}\nreturn component;`,
  )(
    defineComponent, ref, computed, () => {}, () => {}, watch, nextTick,
    () => ({ push() {}, replace() {} }),
    () => ({ name: 'server-edit', params: { id: '7' } }),
    () => ({ async updateServer(_id: number, value: Record<string, unknown>) {
      payload = JSON.parse(JSON.stringify(value));
    } }),
    () => ({ user: { role: 'admin' } }),
    () => {}, () => {},
    () => {}, () => {}, {}, {}, {}, {}, {}, {},
    configTypeOptions, resolveConfigFields, validateConfigFields, configFingerprint, formatBytes,
    buildServerUpdatePayload, hasServerUpdateChanges, serverScriptOperations,
  );
  const state = component.setup({}, { expose() {} });
  state.applyServer({
    id: 7, name: 'Dedicated server', gameId: 'game', agentId: null,
    autoStart: false, configs: [], archive: null,
    ...Object.fromEntries(operations.flatMap((operation) => [
      [operation, `${operation}();`],
      [`${operation}Blockly`, { blocks: { languageVersion: 0, blocks: [{ type: operation }] } }],
    ])),
  });
  return { state, payload: () => payload };
}

test('clearing every server script sends null JavaScript and explicit empty Blockly objects', async () => {
  const form = editor();
  form.state.runScriptsRef.value = { async flush() {
    await Promise.resolve();
    for (const operation of operations) {
      form.state.scripts.value[operation] = '';
      form.state.blockly.value[operation] = {};
    }
  } };
  await form.state.save();
  for (const operation of operations) {
    expect(form.payload()[operation]).toBeNull();
    expect(form.payload()[`${operation}Blockly`]).toEqual({});
  }
});

test('saving unchanged scripts preserves actual saved JavaScript and workspaces', async () => {
  const form = editor();
  const workspaces = JSON.parse(JSON.stringify(form.state.blockly.value));
  await form.state.save();
  expect(form.payload()).toEqual({});
  expect(form.state.blockly.value).toEqual(workspaces);
 });

test('repair rejects a dirty operation and retains other script drafts', async () => {
  const form = editor();
  const workspace = form.state.blockly.value.install;
  const item = { operation: 'install', script: 'install();', workspace };
  expect(form.state.beforeScriptRepair(item)).toBe(true);
  form.state.scripts.value.install = 'changed();';
  expect(form.state.beforeScriptRepair(item)).toBe(false);
  form.state.scripts.value.stop = 'other draft';
  form.state.applyScriptRepair({ ...item, script: 'repaired();' });
  expect(form.state.scripts.value.install).toBe('repaired();');
  expect(form.state.scripts.value.stop).toBe('other draft');
});

test('an uncertain repair blocks form submission', async () => {
  const form = editor();
  form.state.scriptReviewUncertain.value = true;
  await form.state.save();
  expect(form.payload()).toEqual({});
});

test('server script helper explains separation and empty-script defaults above the editor', () => {
  const template = descriptor.template!.content.replace(/\s+/g, ' ');
  expect(template).toContain('Server scripts only. Game client scripts are not inherited.');
  expect(template).toContain('Install extracts the archive');
  expect(template).toContain('Start launches the resolved executable');
  expect(template).toContain('Stop terminates the owned process');
  expect(template).toContain('Uninstall removes the installation (stop it first)');
  expect(template.indexOf('Server scripts only.')).toBeLessThan(template.indexOf('<RunScripts'));
});
