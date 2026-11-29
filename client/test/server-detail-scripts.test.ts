import { expect, test } from 'bun:test';
import { parse } from '@vue/compiler-sfc';

const source = await Bun.file(new URL('../src/views/ServerDetailView.vue', import.meta.url)).text();
const { descriptor } = parse(source);

test('server detail exposes the script preview to admins with built-in agent defaults', async () => {
  expect(descriptor.template!.content).toMatch(/<RunScriptPreviews\s+v-if="isAdmin"[\s\S]*?\bshow-agent-defaults\b/);
  const preview = await Bun.file(new URL('../src/components/RunScriptPreviews.vue', import.meta.url)).text();
  expect(preview).toContain('Server scripts only; game client scripts are not inherited.');
  expect(preview).toContain('Uses built-in agent default');
  expect(preview).toContain('read-only');
});
