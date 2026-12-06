import { describe, expect, it } from 'bun:test';
import type { Server, ServerConfig } from '@/db/schema';
import { serverUpgradeToken } from './server-upgrade-token';

describe('serverUpgradeToken', () => {
  const server: Server = {
    id: 8, name: 'Local', description: null, nameAuto: false, agentId: 3, gameId: 'game',
    sourceRepoId: null, sourceServerId: null, sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
    archive: null, archiveChecksum: null, executable: null, steamAppId: null, gamedigType: null,
    queryPort: null, serverPort: null, maxPlayers: null, serverConfig: { port: 1234 }, serverConfigFields: null,
    status: 'stopped', installStatus: 'idle', isInstalled: false, pid: null, currentPlayers: null, autoStart: false,
    install: null, uninstall: null, play: null, stop: null, query: null,
    installBlockly: null, uninstallBlockly: null, playBlockly: null, stopBlockly: null, queryBlockly: null,
    createdAt: new Date(0), updatedAt: new Date(0),
  };
  const config: ServerConfig = { id: 1, serverId: 8, name: 'Config', description: null, filename: 'config', path: '/config', url: '/config', size: 1, createdAt: new Date(0) };
  const first = { config, contentRevision: 'a'.repeat(64) };
  const second = { config: { ...config, id: 2, name: 'Other', url: '/other' }, contentRevision: 'b'.repeat(64) };

  it('is stable regardless of config and library link ordering', () => {
    expect(serverUpgradeToken(server, [first, second], [4, 9]))
      .toBe(serverUpgradeToken(server, [second, first], [9, 4]));
  });

  it('changes for server edits, config metadata or bytes, and library links', () => {
    const token = serverUpgradeToken(server, [first], [4]);
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(serverUpgradeToken({ ...server, agentId: 7 }, [first], [4])).not.toBe(token);
    expect(serverUpgradeToken({ ...server, serverConfig: { port: 5678 } }, [first], [4])).not.toBe(token);
    expect(serverUpgradeToken(server, [{ ...first, config: { ...first.config, name: 'Edited' } }], [4])).not.toBe(token);
    expect(serverUpgradeToken(server, [{ ...first, contentRevision: 'c'.repeat(64) }], [4])).not.toBe(token);
    expect(serverUpgradeToken(server, [], [4])).not.toBe(token);
    expect(serverUpgradeToken(server, [first], [5])).not.toBe(token);
  });
});