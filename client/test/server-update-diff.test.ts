import { expect, test } from 'bun:test';
import { buildServerUpdatePayload, hasServerUpdateChanges, scriptOperations } from '../src/utils/server-update-diff';
import type { ServerFormSnapshot } from '../src/utils/server-update-diff';
import { configFingerprint } from '../src/utils/server-config';

function snapshot(overrides: Partial<ServerFormSnapshot> = {}): ServerFormSnapshot {
  const base: ServerFormSnapshot = {
    name: 'Counter-Strike Server',
    description: 'LAN instance',
    gameId: 'game-uuid',
    agentId: 3,
    steamAppId: null,
    executable: 'srcds_run',
    gamedigType: 'csgo',
    queryPort: 27015,
    serverPort: 27015,
    maxPlayers: 24,
    autoStart: false,
    configFields: [{ key: 'hostname', type: 'text' }],
    configFieldsFingerprint: configFingerprint([{ key: 'hostname', type: 'text' }]),
    scripts: { install: '', uninstall: '', play: 'await run(executable);', stop: '', query: '' },
    blockly: { install: {}, uninstall: {}, play: { blocks: { languageVersion: 0 } }, stop: {}, query: {} },
  };
  return { ...base, ...overrides };
}

test('an unchanged draft produces an empty payload', () => {
  const baseline = snapshot();
  const payload = buildServerUpdatePayload(baseline, snapshot());
  expect(payload).toEqual({});
  expect(hasServerUpdateChanges(payload)).toBe(false);
});

test('only changed fields are included', () => {
  const payload = buildServerUpdatePayload(snapshot(), snapshot({ name: 'Renamed', maxPlayers: 32 }));
  expect(payload).toEqual({ name: 'Renamed', maxPlayers: 32 });
  expect(hasServerUpdateChanges(payload)).toBe(true);
});

test('nullable fields clear with null, not omission', () => {
  const payload = buildServerUpdatePayload(snapshot(), snapshot({
    description: '',
    agentId: null,
    gamedigType: null,
  }));
  expect(payload).toEqual({ description: null, agentId: null, gamedigType: null });
});

test('a blank name is sent so the server re-derives the auto name', () => {
  const payload = buildServerUpdatePayload(snapshot(), snapshot({ name: '' }));
  expect(payload).toEqual({ name: '' });
});

test('agentId is omitted unless the assignment changed', () => {
  expect(buildServerUpdatePayload(snapshot(), snapshot({ name: 'Other' }))).not.toHaveProperty('agentId');
  expect(buildServerUpdatePayload(snapshot(), snapshot({ agentId: 4 }))).toEqual({ agentId: 4 });
});

test('switching install source sends the effective steamAppId', () => {
  const zip = snapshot();
  const steamcmd = snapshot({ steamAppId: '232330' });
  expect(buildServerUpdatePayload(zip, steamcmd)).toEqual({ steamAppId: '232330' });
  expect(buildServerUpdatePayload(steamcmd, zip)).toEqual({ steamAppId: null });
  expect(buildServerUpdatePayload(zip, snapshot())).toEqual({});
});

test('non-nullable fields cannot be cleared: blank values stay omitted', () => {
  const payload = buildServerUpdatePayload(snapshot(), snapshot({
    executable: '',
    queryPort: null,
    serverPort: null,
    maxPlayers: null,
  }));
  expect(payload).toEqual({});
});

test('non-nullable fields are sent when changed to a value', () => {
  const payload = buildServerUpdatePayload(snapshot(), snapshot({
    executable: 'srcds_linux',
    queryPort: 27016,
    serverPort: 27017,
    maxPlayers: 16,
  }));
  expect(payload).toEqual({ executable: 'srcds_linux', queryPort: 27016, serverPort: 27017, maxPlayers: 16 });
});

test('config field definitions are sent only when their fingerprint changed', () => {
  const baseline = snapshot();
  expect(buildServerUpdatePayload(baseline, snapshot())).not.toHaveProperty('serverConfigFields');
  const fields = [{ key: 'hostname', type: 'text' as const }, { key: 'sv_lan', type: 'boolean' as const }];
  const payload = buildServerUpdatePayload(baseline, snapshot({
    configFields: fields,
    configFieldsFingerprint: configFingerprint(fields),
  }));
  expect(payload).toEqual({ serverConfigFields: fields });
});

test('a changed script sends its workspace together, and vice versa', () => {
  const scriptOnly = buildServerUpdatePayload(snapshot(), snapshot({
    scripts: { ...snapshot().scripts, play: 'await run(executable, { "-D": "" });' },
  }));
  expect(scriptOnly).toEqual({
    play: 'await run(executable, { "-D": "" });',
    playBlockly: snapshot().blockly.play,
  });

  const workspaceOnly = buildServerUpdatePayload(snapshot(), snapshot({
    blockly: { ...snapshot().blockly, play: { blocks: { languageVersion: 0, blocks: [] } } },
  }));
  expect(workspaceOnly).toEqual({
    play: 'await run(executable);',
    playBlockly: { blocks: { languageVersion: 0, blocks: [] } },
  });
});

test('clearing a script sends null plus an empty workspace pair', () => {
  const payload = buildServerUpdatePayload(snapshot(), snapshot({
    scripts: { ...snapshot().scripts, play: '' },
    blockly: { ...snapshot().blockly, play: {} },
  }));
  expect(payload).toEqual({ play: null, playBlockly: {} });
});

test('workspace comparison ignores key reordering from Blockly round-trips', () => {
  const baseline = snapshot({
    blockly: { ...snapshot().blockly, install: { a: 1, b: { c: 2, d: 3 } } },
  });
  const reordered = snapshot({
    blockly: { ...snapshot().blockly, install: { b: { d: 3, c: 2 }, a: 1 } },
  });
  expect(buildServerUpdatePayload(baseline, reordered)).toEqual({});
});

test('untouched operations are never included', () => {
  const payload = buildServerUpdatePayload(snapshot(), snapshot({
    scripts: { ...snapshot().scripts, stop: 'await stopProcess();' },
  }));
  expect(Object.keys(payload).sort()).toEqual(['stop', 'stopBlockly']);
  for (const operation of scriptOperations) {
    if (operation === 'stop') continue;
    expect(payload).not.toHaveProperty(operation);
    expect(payload).not.toHaveProperty(`${operation}Blockly`);
  }
});

test('runtime state, serverConfig values and archive fields are never sent', () => {
  const payload = buildServerUpdatePayload(snapshot(), snapshot({
    name: 'Renamed',
    description: 'Updated',
    agentId: null,
    steamAppId: '90',
    executable: 'other',
    gamedigType: null,
    queryPort: 1,
    serverPort: 2,
    maxPlayers: 3,
    autoStart: true,
    configFields: [],
    configFieldsFingerprint: configFingerprint([]),
    scripts: { install: 'i', uninstall: 'u', play: 'p', stop: 's', query: 'q' },
    blockly: { install: {}, uninstall: {}, play: {}, stop: {}, query: {} },
  }));
  for (const forbidden of ['status', 'installStatus', 'isInstalled', 'pid', 'currentPlayers', 'serverConfig', 'archive', 'archiveChecksum']) {
    expect(payload).not.toHaveProperty(forbidden);
  }
});