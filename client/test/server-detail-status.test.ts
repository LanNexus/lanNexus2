import { expect, test } from 'bun:test';
import { parse } from '@vue/compiler-sfc';
import { baseParse, NodeTypes, type ElementNode, type TemplateChildNode } from '@vue/compiler-dom';

const source = await Bun.file(new URL('../src/views/ServerDetailView.vue', import.meta.url)).text();
const { descriptor } = parse(source);
const template = descriptor.template!.content.replace(/\s+/g, ' ');
const detailElements = elements(baseParse(descriptor.template!.content).children);

function elements(children: TemplateChildNode[]): ElementNode[] {
  return children.flatMap((node) => node.type === NodeTypes.ELEMENT
    ? [node, ...elements(node.children)] : []);
}

function directive(node: ElementNode, name: string, argument?: string): string | undefined {
  const prop = node.props.find((prop) => prop.type === NodeTypes.DIRECTIVE
    && prop.name === name
    && (argument === undefined || (prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION && prop.arg.content === argument)));
  return prop?.type === NodeTypes.DIRECTIVE && prop.exp?.type === NodeTypes.SIMPLE_EXPRESSION
    ? prop.exp.content : undefined;
}

function attribute(node: ElementNode, name: string): string | undefined {
  const prop = node.props.find((prop) => prop.type === NodeTypes.ATTRIBUTE && prop.name === name);
  return prop?.type === NodeTypes.ATTRIBUTE ? prop.value?.content : undefined;
}

function text(node: ElementNode): string {
  return node.children.map((child) => child.type === NodeTypes.TEXT ? child.content
    : child.type === NodeTypes.ELEMENT ? text(child) : '').join(' ').replace(/\s+/g, ' ').trim();
}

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

test('stopping waits for agent confirmation', () => {
  expect(template).toContain('Stop requested. Waiting for the agent to confirm the process has stopped.');
});

test.each([
  ['start', 'start'], ['stop', 'stop'], ['restart', 'restart'],
  ['install', 'installation'], ['uninstall', 'installation'], ['reinstall', 'reinstall'],
])(
  '%s lifecycle button uses its availability check', (action, control) => {
    const buttons = detailElements.filter((node) => node.tag === 'button'
      && text(node).toLowerCase() === action);
    expect(buttons).toHaveLength(1);
    expect(directive(buttons[0]!, 'on', 'click')).toBe(`runLifecycle('${action}')`);
    expect(directive(buttons[0]!, 'bind', 'disabled')).toBe(`!lifecycleControls.${control}`);
  },
);

test('archive management is absent from detail but remains available on the server form', async () => {
  const formSource = await Bun.file(new URL('../src/views/ServerFormView.vue', import.meta.url)).text();
  const { descriptor: form } = parse(formSource);
  const formElements = elements(baseParse(form.template!.content).children);

  expect(detailElements.filter((node) => /^h[1-6]$/.test(node.tag) && text(node) === 'Archive')).toHaveLength(0);
  expect(detailElements.filter((node) => directive(node, 'bind', 'href') === 'server.archive')).toHaveLength(0);
  expect(detailElements.filter((node) => directive(node, 'on', 'click') === 'removeArchive'
    || directive(node, 'on', 'change') === 'onArchiveChange')).toHaveLength(0);

  expect(formElements.filter((node) => /^h[1-6]$/.test(node.tag) && text(node) === 'Archive')).toHaveLength(1);
  const uploads = formElements.filter((node) => node.tag === 'input'
    && directive(node, 'on', 'change') === 'onArchiveChange');
  expect(uploads).toHaveLength(1);
  expect(attribute(uploads[0]!, 'type')).toBe('file');
  expect(attribute(uploads[0]!, 'accept')).toBe('.zip');
  expect(directive(uploads[0]!, 'bind', 'disabled')).toBe('archiveUploading');

  const removals = formElements.filter((node) => node.tag === 'button'
    && directive(node, 'on', 'click') === 'removeArchive');
  expect(removals).toHaveLength(1);
  expect(directive(removals[0]!, 'if')).toBe('isEdit');
  expect(text(removals[0]!)).toBe('Remove');
  expect(formElements.filter((node) => node.tag === 'a'
    && directive(node, 'bind', 'href') === 'currentArchive' && text(node) === 'Download')).toHaveLength(1);
});
