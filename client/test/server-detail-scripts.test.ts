import { expect, test } from 'bun:test';
import { parse } from '@vue/compiler-sfc';

const source = await Bun.file(new URL('../src/views/ServerDetailView.vue', import.meta.url)).text();
const { descriptor } = parse(source);

test('server detail explains server-only scripts and built-in agent defaults', () => {
  const template = descriptor.template!.content.replace(/\s+/g, ' ');
  const scripts = template.slice(template.indexOf('<!-- Run Scripts -->'), template.indexOf('<!-- Live Status -->'));
  expect(scripts).toContain('Server scripts only; game client scripts are not inherited.');
  expect(scripts).toContain("Unset scripts use the agent's built-in operation defaults.");
  expect(scripts).toContain('Uses built-in agent default');
  expect(scripts).not.toMatch(/game\s+defaults?/i);
  expect(scripts).toContain('v-if="server[tab.key]"');
  expect(scripts).toContain('{{ server[tab.key] }}');
});
