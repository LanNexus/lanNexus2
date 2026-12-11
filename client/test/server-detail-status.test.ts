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

test('staff tabs retain their panels and restrict diagnostics and RCON settings to admins', () => {
  const tablist = detailElements.find((node) => attribute(node, 'class')?.includes('tabs-box'));
  expect(tablist).toBeTruthy();
  expect(attribute(tablist, 'class')).not.toContain('tabs-boxed');
  const radios = elements(tablist!.children).filter((node) => node.tag === 'input' && attribute(node, 'type') === 'radio');
  expect(radios).toHaveLength(6);
  expect(radios.every((radio) => attribute(radio, 'name') === 'server-detail-tabs')).toBe(true);
  for (const name of ['overview', 'configuration', 'files', 'console', 'diagnostics', 'management']) {
    const panel = detailElements.find((node) => attribute(node, 'id') === `server-panel-${name}`)!;
    expect(attribute(panel, 'role')).toBe('tabpanel');
    expect(attribute(panel, 'class')).toContain('tab-content');
    expect(directive(panel, 'show')).toBeUndefined();
    expect(attribute(panel, 'aria-labelledby')).toBe(`server-tab-${name}`);
  }
  expect(directive(detailElements.find((node) => node.tag === 'RconSettings')!, 'if')).toBe('isAdmin && server.id === parseId()');
  expect(directive(detailElements.find((node) => attribute(node, 'id') === 'server-panel-diagnostics')!, 'if')).toBe('isAdmin && !isImported');
  expect(directive(detailElements.find((node) => attribute(node, 'id') === 'server-panel-management')!, 'if')).toBe('isAdmin');
  expect(source).toContain("activeTab.value = 'overview'");
  expect(source).toContain('@configure="configureRcon"');
  expect(source).toContain('@changed="rconSettingsChanged"');
});

test('imported servers retain gameplay configuration and config files while hiding library files and scripts', () => {
  const configuration = detailElements.find((node) => attribute(node, 'id') === 'server-panel-configuration')!;
  expect(directive(configuration, 'if')).toBeUndefined();
  expect(directive(detailElements.find((node) => attribute(node, 'id') === 'server-tab-configuration')!, 'if')).toBeUndefined();
  expect(elements(configuration.children).some((node) => node.tag === 'ServerConfiguration')).toBe(true);
  const configFiles = elements(configuration.children).find((node) => node.tag === 'section' && text(node).includes('Configs'))!;
  expect(directive(configFiles, 'if')).toBeUndefined();
  expect(elements(configFiles.children).some((node) => directive(node, 'bind', 'to')?.includes('server-config-edit'))).toBe(true);
  expect(elements(configFiles.children).some((node) => directive(node, 'if') === 'isAdmin && !isImported' && text(node) === 'Manage config files')).toBe(true);
  for (const name of ['files', 'diagnostics']) {
    expect(directive(detailElements.find((node) => attribute(node, 'id') === `server-panel-${name}`)!, 'if')).toContain('!isImported');
  }
  expect(source).toContain('await store.convertServer(id)');
  expect(source).toContain('Convert to local server');
});

test('lifecycle controls stay outside the tabs and deletion is isolated in management', () => {
  const controls = detailElements.find((node) => attribute(node, 'aria-label') === 'Server controls')!;
  for (const name of ['overview', 'configuration', 'files', 'console', 'diagnostics', 'management']) {
    const panel = detailElements.find((node) => attribute(node, 'id') === `server-panel-${name}`)!;
    expect(elements(panel.children)).not.toContain(controls);
  }
  const management = detailElements.find((node) => attribute(node, 'id') === 'server-panel-management')!;
  const danger = elements(management.children).find((node) => attribute(node, 'aria-labelledby') === 'server-danger-heading')!;
  expect(elements(danger.children).some((node) => directive(node, 'on', 'click') === 'handleDelete')).toBe(true);
  expect(elements(management.children).some((node) => directive(node, 'on', 'click') === 'handleClone')).toBe(true);
  expect(elements(management.children).some((node) => directive(node, 'on', 'click') === 'handleExport')).toBe(true);
  expect(source).toContain('if (!confirm(`Delete server');
});

test('config files are listed in Configuration while library files remain in Files', () => {
  const configuration = detailElements.find((node) => attribute(node, 'id') === 'server-panel-configuration')!;
  const files = detailElements.find((node) => attribute(node, 'id') === 'server-panel-files')!;
  const isConfigEdit = (node: ElementNode) => directive(node, 'bind', 'to')?.includes('server-config-edit');
  expect(elements(configuration.children).filter(isConfigEdit)).toHaveLength(1);
  expect(elements(files.children).filter(isConfigEdit)).toHaveLength(0);
  expect(elements(files.children).some((node) => node.tag === 'LibraryFileAttachments')).toBe(true);
});

test('lifecycle actions are selected by installation and run state', () => {
  const controls = detailElements.find((node) => attribute(node, 'aria-label') === 'Server controls')!;
  const nodes = elements(controls.children);
  expect(nodes.some((node) => directive(node, 'if') === "server.installStatus === 'installing'")).toBe(true);
  expect(nodes.some((node) => directive(node, 'else-if') === "server.status === 'stopping'")).toBe(true);
  const running = nodes.find((node) => directive(node, 'else-if') === "server.status === 'running' || server.status === 'starting'")!;
  expect(elements(running.children).some((node) => directive(node, 'on', 'click') === "runLifecycle('stop')")).toBe(true);
  expect(elements(running.children).some((node) => directive(node, 'if') === "server.status === 'running'" && directive(node, 'on', 'click') === "runLifecycle('restart')")).toBe(true);
  const installed = nodes.find((node) => directive(node, 'else-if') === 'server.isInstalled')!;
  expect(elements(installed.children).filter((node) => directive(node, 'on', 'click')?.startsWith('runLifecycle')).map((node) => text(node))).toEqual(['Start', 'Uninstall']);
  expect(nodes.some((node) => directive(node, 'else') !== undefined)).toBe(false);
  const install = nodes.find((node) => directive(node, 'on', 'click') === "runLifecycle('install')")!;
  expect(install.props.some((prop) => prop.type === NodeTypes.DIRECTIVE && prop.name === 'else')).toBe(true);
  const configuration = detailElements.find((node) => attribute(node, 'id') === 'server-panel-configuration')!;
  expect(elements(configuration.children).some((node) => directive(node, 'on', 'click') === "runLifecycle('reinstall')")).toBe(true);
});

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

test('live status lives in overview and refreshes automatically while running', () => {
  const overview = detailElements.find((node) => attribute(node, 'id') === 'server-panel-overview')!;
  const diagnostics = detailElements.find((node) => attribute(node, 'id') === 'server-panel-diagnostics')!;
  const isQueryButton = (node: ElementNode) => node.tag === 'button' && text(node) === 'Query Status';
  // The query button stays inside Overview, inline in the Queried grid row.
  const controls = detailElements.find((node) => attribute(node, 'aria-label') === 'Server controls')!;
  expect(elements(overview.children).some(isQueryButton)).toBe(true);
  expect(elements(controls.children).some(isQueryButton)).toBe(false);
  expect(elements(diagnostics.children).some(isQueryButton)).toBe(false);
  expect(template).toContain('formatDateTime(liveStatus?.queriedAt ?? null)');
  // Polling is gated on the overview tab, page visibility, and a running server.
  expect(source).toContain("activeTab.value === 'overview' && pageVisible.value && canAutoQueryStatus.value");
  expect(source).toContain("server.value?.status === 'running'");
  expect(source).toContain('setInterval');
  expect(source).toContain('stopLiveStatusPolling');
  // Stale live data is dropped when the server stops.
  expect(source).toContain('store.invalidateLiveStatus()');
  // Live and stored data share one card and one players value; no duplicate rows.
  expect(source).toContain('playersDisplay');
  expect(source).not.toContain('Current Players');
  expect(source).not.toContain('Max Players');
  const overviewCards = overview.children.filter((node) => node.type === NodeTypes.ELEMENT);
  expect(overviewCards).toHaveLength(1);
});

test('live players render as an avatar grid with best-effort profile matching', () => {
  expect(template).toContain('grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4');
  expect(source).toContain('playerAvatar(player.name)');
  expect(source).toContain('getGameSessions(gameId, true)');
  expect(source).toContain("getAvatarUrl(match?.avatarOptions || { seed: name || 'player' }, 'svg')");
});

test('diagnostics lists server logs above the script previews', () => {
  const diagnostics = detailElements.find((node) => attribute(node, 'id') === 'server-panel-diagnostics')!;
  const tags = diagnostics.children.filter((node) => node.type === NodeTypes.ELEMENT).map((node) => (node as ElementNode).tag);
  expect(tags.indexOf('ServerLogs')).toBeGreaterThanOrEqual(0);
  expect(tags.indexOf('ServerLogs')).toBeLessThan(tags.indexOf('RunScriptPreviews'));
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
