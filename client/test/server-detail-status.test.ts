import { expect, test } from 'bun:test';
import { parse } from '@vue/compiler-sfc';

const source = await Bun.file(new URL('../src/views/ServerDetailView.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const template = descriptor.template!.content.replace(/\s+/g, ' ');

test('starting explains the query readiness gate and stop request on timeout', () => {
  const starting = template.slice(template.indexOf('<p v-if="server.status === \'starting\'"'), template.indexOf('<p v-else-if="server.status === \'running\'"'));
  expect(starting).toContain('v-if="server.gamedigType"');
  expect(starting).toContain('Waiting for a game-server query response. A startup timeout requests a stop.');
  expect(starting).toContain('For GameDig-enabled servers, Starting waits for a game-server query response; a startup timeout requests a stop.');
});

test('running distinguishes query confirmation from process-only liveness without assuming the game fallback', () => {
  const running = template.slice(template.indexOf('<p v-else-if="server.status === \'running\'"'), template.indexOf('<p v-else-if="server.status === \'stopping\'"'));
  expect(running).toContain('v-if="server.gamedigType"');
  expect(running).toContain('Running was confirmed by a game-server query response.');
  expect(running).toContain('For GameDig-enabled servers, Running follows a successful query response.');
  expect(running).toContain('Without GameDig, Running only means the process is alive; readiness is unverified.');
});

test('stopping waits for confirmation and lifecycle actions retain their existing disabled condition', () => {
  expect(template).toContain('Stop requested. Waiting for the agent to confirm the process has stopped.');
  const actions = template.slice(template.indexOf('<!-- Lifecycle actions -->'), template.indexOf('<!-- Archive -->'));
  expect(actions.match(/:disabled="lifecycleLoading"/g)).toHaveLength(4);
});
