import { expect, test } from 'bun:test';
import { parse } from '@vue/compiler-sfc';
import { baseParse, NodeTypes, type ElementNode, type TemplateChildNode } from '@vue/compiler-dom';

async function view(name: string) {
  const source = await Bun.file(new URL(`../src/views/${name}.vue`, import.meta.url)).text();
  const { descriptor } = parse(source);
  return { script: descriptor.scriptSetup!.content, nodes: baseParse(descriptor.template!.content).children };
}

function directive(node: ElementNode, name: string, argument?: string): string | undefined {
  const prop = node.props.find((prop) => prop.type === NodeTypes.DIRECTIVE && prop.name === name
    && (argument === undefined || (prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION && prop.arg.content === argument)));
  return prop?.type === NodeTypes.DIRECTIVE && prop.exp?.type === NodeTypes.SIMPLE_EXPRESSION
    ? prop.exp.content : undefined;
}

function elements(nodes: TemplateChildNode[], adminOnly = false): { node: ElementNode; adminOnly: boolean }[] {
  return nodes.flatMap((node) => {
    if (node.type !== NodeTypes.ELEMENT) return [];
    const guarded = adminOnly || directive(node, 'if') === 'isAdmin';
    return [{ node, adminOnly: guarded }, ...elements(node.children, guarded)];
  });
}

test('Servers is a public main navigation link, not an admin-index entry', async () => {
  const source = await Bun.file(new URL('../src/config/navigation.ts', import.meta.url)).text();
  const admin = source.slice(source.indexOf('export const adminPages'), source.indexOf('export const navItems'));
  const navigation = source.slice(source.indexOf('export const navItems'));
  expect(admin).not.toContain("path: '/servers'");
  const entries = navigation.split('\n').filter((line) => line.includes("path: '/servers'"));
  expect(entries).toHaveLength(1);
  expect(entries[0]).toContain('nav: true');
  expect(entries[0]).not.toContain('admin: true');
});

test('public server list keeps browsing and downloads but hides import, creation and agent filtering', async () => {
  const { nodes, script } = await view('ServersView');
  const all = elements(nodes);
  for (const [event, handler] of [['click', 'importInput?.click()'], ['change', 'onImportChange'], ['change', 'onAgentChange']]) {
    const controls = all.filter(({ node }) => directive(node, 'on', event) === handler);
    expect(controls).toHaveLength(1);
    expect(controls[0]!.adminOnly).toBe(true);
  }
  const create = all.filter(({ node }) => node.props.some((prop) => prop.type === NodeTypes.ATTRIBUTE
    && prop.name === 'to' && prop.value?.content === '/servers/new'));
  expect(create).toHaveLength(1);
  expect(create[0]!.adminOnly).toBe(true);
  for (const handler of ['onSearchInput', 'onGameChange', 'onStatusChange']) {
    expect(all.some(({ node, adminOnly }) => !adminOnly && node.props.some((prop) => prop.type === NodeTypes.DIRECTIVE
      && prop.name === 'on' && prop.exp?.type === NodeTypes.SIMPLE_EXPRESSION && prop.exp.content === handler))).toBe(true);
  }
  expect(all.some(({ node, adminOnly }) => !adminOnly && directive(node, 'bind', 'href') === 'server.archive')).toBe(true);
  expect(script).toMatch(/isAdmin\.value\s*\?\s*listAgents\(/);
  expect(script).toMatch(/if \(!isAdmin\.value\) store\.setAgentFilter\(''\)/);
});

test('public detail hides management, lifecycle, live queries and agent links while retaining config downloads', async () => {
  const { nodes } = await view('ServerDetailView');
  const all = elements(nodes);
  for (const handler of ['handleExport', 'handleDelete', 'queryStatus', ...['start', 'stop', 'install', 'uninstall'].map((action) => `runLifecycle('${action}')`)]) {
    const controls = all.filter(({ node }) => directive(node, 'on', 'click') === handler);
    expect(controls).toHaveLength(1);
    expect(controls[0]!.adminOnly).toBe(true);
  }
  const managementLinks = all.filter(({ node }) => node.tag === 'router-link'
    && /\/edit|server-config-edit|\/agents\//.test(directive(node, 'bind', 'to') ?? ''));
  expect(managementLinks).toHaveLength(4);
  expect(managementLinks.every(({ adminOnly }) => adminOnly)).toBe(true);
  expect(all.find(({ node }) => node.tag === 'ServerConfiguration')?.adminOnly).toBe(true);
  expect(all.some(({ node, adminOnly }) => !adminOnly && directive(node, 'bind', 'href') === 'config.url')).toBe(true);
});

test('management handlers reject non-admin calls before accessing files, confirming or dispatching work', async () => {
  for (const [name, handlers] of [
    ['ServersView', ['onImportChange', 'onAgentChange']],
    ['ServerDetailView', ['queryStatus', 'runLifecycle', 'handleDelete', 'handleExport']],
  ] as const) {
    const { script } = await view(name);
    for (const handler of handlers) {
      expect(script).toMatch(new RegExp(`function ${handler}\\([^\\n]*\\)\\s*\\{\\s*if \\(!isAdmin\\.value\\) return;`));
    }
  }
});
