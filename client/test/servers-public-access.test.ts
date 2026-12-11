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
    const guard = directive(node, 'if');
    const guarded = adminOnly || (guard !== undefined && guard.split('&&').some((part) => part.trim() === 'isAdmin'));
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

test('server detail gives players connection information and reserves existing details for staff', async () => {
  const { nodes, script } = await view('ServerDetailView');
  const all = elements(nodes);
  const layout = all.find(({ node }) => node.tag === 'PageLayout')!.node;
  const branches = layout.children.filter((node): node is ElementNode => node.type === NodeTypes.ELEMENT);
  const player = branches.find((node) => directive(node, 'if') === 'server && !showStaffDetails')!;
  const staff = branches.find((node) => directive(node, 'else-if') === 'server')!;
  const playerElements = elements(player.children);
  const staffElements = elements(staff.children);
  expect(playerElements.some(({ node }) => node.tag === 'a' && directive(node, 'bind', 'href') === 'joinUrl')).toBe(true);
  expect(staffElements.some(({ node }) => node.tag === 'a' && directive(node, 'bind', 'href') === 'joinUrl')).toBe(true);
  expect(script).toMatch(/isAdmin\.value \|\| auth\.user\?\.role === 'moderator'/);
  expect(playerElements.some(({ node }) => directive(node, 'on', 'click') === 'copyAddress')).toBe(true);
  expect(playerElements.some(({ node }) => directive(node, 'if') === 'server.description')).toBe(true);
  expect(playerElements.some(({ node }) => directive(node, 'bind', 'value') === 'connectAddress')).toBe(true);
  for (const tag of ['LibraryFileAttachments', 'RunScriptPreviews', 'ServerLogs']) {
    expect(playerElements.some(({ node }) => node.tag === tag)).toBe(false);
    expect(staffElements.some(({ node }) => node.tag === tag)).toBe(true);
  }
  for (const action of ['start', 'stop', 'restart', 'install', 'uninstall', 'reinstall']) {
    const handler = `runLifecycle('${action}')`;
    expect(playerElements.some(({ node }) => directive(node, 'on', 'click') === handler)).toBe(false);
    expect(staffElements.filter(({ node }) => directive(node, 'on', 'click') === handler)).toHaveLength(1);
  }
  expect(staffElements.some(({ node }) => node.tag === 'section'
    && node.props.some((prop) => prop.type === NodeTypes.ATTRIBUTE && prop.name === 'aria-label'
      && prop.value?.content === 'Server controls'))).toBe(true);
  for (const handler of ['handleExport', 'handleDelete', 'queryStatus']) {
    const controls = all.filter(({ node }) => directive(node, 'on', 'click') === handler);
    expect(controls).toHaveLength(1);
    expect(controls[0]!.adminOnly).toBe(true);
  }
  const managementLinks = all.filter(({ node }) => node.tag === 'router-link'
    && /\/edit|\/agents\//.test(directive(node, 'bind', 'to') ?? ''));
  expect(managementLinks).toHaveLength(3);
  expect(managementLinks.every(({ adminOnly }) => adminOnly)).toBe(true);
  expect(staffElements.find(({ node }) => node.tag === 'RunScriptPreviews')?.adminOnly).toBe(true);
  const logs = staffElements.find(({ node }) => node.tag === 'ServerLogs');
  expect(logs?.adminOnly).toBe(true);
  expect(directive(logs!.node, 'bind', 'server-id')).toBe('server.id');
  expect(directive(logs!.node, 'bind', 'agent-id')).toBe('server.agentId');
  expect(staffElements.find(({ node }) => node.tag === 'ServerConfiguration')?.adminOnly).toBe(false);
  expect(staffElements.find(({ node }) => directive(node, 'bind', 'to')?.includes('server-config-edit'))?.adminOnly).toBe(false);
  expect(playerElements.some(({ node }) => directive(node, 'bind', 'href') === 'config.url')).toBe(false);
  expect(staffElements.find(({ node }) => directive(node, 'bind', 'href') === 'config.url')?.adminOnly).toBe(true);
});

test('management handlers reject non-admin calls before accessing files, confirming or dispatching work', async () => {
  for (const [name, handlers] of [
    ['ServersView', ['onImportChange', 'onAgentChange']],
    ['ServerDetailView', ['queryStatus', 'handleDelete', 'handleExport']],
  ] as const) {
    const { script } = await view(name);
    for (const handler of handlers) {
      expect(script).toMatch(new RegExp(`function ${handler}\\([^\\n]*\\)\\s*\\{\\s*if \\(!isAdmin\\.value\\) return;`));
    }
  }
});
