import { describe, it, expect, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { exportServer } from './servers.export';
import { bufferZip } from '@/shared/utils/zip-export.test-helper';
import { version as appVersion } from '../../../package.json';
import {
  SERVER_ARCHIVE_UPLOAD_DIR,
  SERVER_CONFIG_UPLOAD_DIR,
  UPLOAD_SERVER_ARCHIVE_BASE_URL,
  UPLOAD_SERVER_CONFIG_BASE_URL,
} from '../../middleware/upload';
import type { Server, ServerConfig } from '../../db/schema';
import { ServerResource, hideServerScripts } from './servers.resource';
import type { SerializedServer } from '@/ws/events';

// These tests write real files into the upload directories and remove them
// afterwards, mirroring how the controllers use them.
const createdFiles: string[] = [];

function trackFile(dir: string, filename: string, content: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, content);
  createdFiles.push(filePath);
  return filePath;
}

afterEach(() => {
  for (const file of createdFiles) {
    try { fs.unlinkSync(file); } catch { /* ignore */ }
  }
  createdFiles.length = 0;
});

function makeServer(overrides: Partial<Server> = {}): Server {
  return {
    id: 1,
    name: 'Test Server',
    description: 'A server for weekend matches.',
    nameAuto: false,
    gameId: 'game-uuid',
    agentId: null,
    sourceRepoId: null,
    sourceServerId: null,
    sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
    archive: null,
    archiveChecksum: null,
    executable: null,
    steamAppId: null,
    gamedigType: null,
    queryPort: null,
    serverPort: null,
    maxPlayers: null,
    serverConfig: null,
    serverConfigFields: null,
    status: 'stopped',
    installStatus: 'idle',
    isInstalled: false,
    pid: null,
    currentPlayers: null,
    autoStart: false,
    install: null,
    uninstall: null,
    play: null,
    stop: null,
    query: null,
    installBlockly: null,
    uninstallBlockly: null,
    playBlockly: null,
    stopBlockly: null,
    queryBlockly: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    id: 1,
    serverId: 1,
    name: 'server.cfg',
    description: null,
    filename: 'server.cfg',
    path: '/tmp/server.cfg',
    url: `${UPLOAD_SERVER_CONFIG_BASE_URL}/config-1.cfg`,
    size: 11,
    createdAt: new Date(),
    ...overrides,
  };
}

describe('exportServer', () => {
  it('serializes provenance for viewers while redacting scripts', () => {
    const legacy: SerializedServer = new ServerResource(makeServer()).toArray();
    expect(legacy).toMatchObject({ sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null });
    const server = makeServer({ sourceRepoGeneration: 'generation', sourceRevision: 7, sourceRevisionDigest: 'digest', play: 'secret', playBlockly: { secret: true } });
    const event: SerializedServer = new ServerResource(server).toArray();
    expect(event).toMatchObject({ sourceRepoGeneration: 'generation', sourceRevision: 7, sourceRevisionDigest: 'digest', play: 'secret' });
    for (const redacted of [ServerResource.forViewer(server, 'user'), hideServerScripts(event)]) {
      expect(redacted).toMatchObject({ sourceRepoGeneration: 'generation', sourceRevision: 7, sourceRevisionDigest: 'digest', play: null, playBlockly: null });
    }
  });

  it('exports a server with game-server.json and game metadata', async () => {
    const server = makeServer({ steamAppId: '1234567890', sourceRepoGeneration: 'generation', sourceRevision: 7, sourceRevisionDigest: 'digest' });
    const { buffer, filename } = await bufferZip(exportServer(
      server,
      { id: 'game-uuid', name: 'Test Game' },
      [],
    ));

    expect(buffer.length).toBeGreaterThan(0);
    expect(filename).toContain('Test_Server');

    const zip = new AdmZip(buffer);
    const manifest = JSON.parse(zip.getEntry('game-server.json')!.getData().toString());
    expect(manifest.name).toBe('Test Server');
    expect(manifest.appVersion).toBe(appVersion);
    expect(manifest.description).toBe('A server for weekend matches.');
    expect(manifest.game_name).toBe('Test Game');
    expect(manifest.gameId).toBe('game-uuid');
    expect(manifest.steamAppId).toBe('1234567890');
    expect(manifest.status).toBe('stopped');
    expect(manifest).not.toHaveProperty('sourceRepoGeneration');
    expect(manifest).not.toHaveProperty('sourceRevision');
    expect(manifest).not.toHaveProperty('sourceRevisionDigest');
    expect(manifest.configs).toEqual([]);
    expect(manifest.libraryFiles).toEqual({ version: 1, items: [] });
    expect(manifest.fileReferences).toEqual({ version: 1, libraryFiles: [], configs: [], serverConfigLibraryFiles: [] });
  });

  it('can omit status for repository exports', async () => {
    const { buffer } = await bufferZip(exportServer(
      makeServer({ status: 'running' }), undefined, [], undefined, { omitStatus: true },
    ));
    const zip = new AdmZip(buffer);
    const manifest = JSON.parse(zip.getEntry('game-server.json')!.getData().toString());
    expect(manifest).not.toHaveProperty('status');
  });

  it('includes the archive and config files', async () => {
    trackFile(SERVER_ARCHIVE_UPLOAD_DIR, 'archive-1.zip', 'zip-content');
    const configPath = trackFile(SERVER_CONFIG_UPLOAD_DIR, 'config-1.cfg', 'cfg-content');

    const server = makeServer({ archive: `${UPLOAD_SERVER_ARCHIVE_BASE_URL}/archive-1.zip` });
    const configs = [
      makeConfig({ path: configPath, url: `${UPLOAD_SERVER_CONFIG_BASE_URL}/config-1.cfg` }),
    ];

    const { buffer } = await bufferZip(exportServer(server, undefined, configs));
    const zip = new AdmZip(buffer);

    expect(zip.getEntry('archive/server-archive.zip')).not.toBeNull();
    expect(zip.getEntry('configs/server.cfg')).not.toBeNull();

    const manifest = JSON.parse(zip.getEntry('game-server.json')!.getData().toString());
    expect(manifest.archive_filename).toBe('archive/server-archive.zip');
    expect(manifest.configs).toHaveLength(1);
    expect(manifest.configs[0].filename).toBe('server.cfg');
    expect(manifest.fileReferences.configs).toEqual([{ name: 'server.cfg', sourceUrl: `${UPLOAD_SERVER_CONFIG_BASE_URL}/config-1.cfg`, entry: 'configs/server.cfg' }]);
  });

  it('handles a missing archive file without failing', async () => {
    const server = makeServer({ archive: `${UPLOAD_SERVER_ARCHIVE_BASE_URL}/missing.zip` });
    const { buffer } = await bufferZip(exportServer(server, undefined, []));

    const zip = new AdmZip(buffer);
    expect(zip.getEntry('archive/server-archive.zip')).toBeNull();
    // The manifest still records where the archive would live on import.
    const manifest = JSON.parse(zip.getEntry('game-server.json')!.getData().toString());
    expect(manifest.archive_filename).toBe('archive/server-archive.zip');
  });

  it('sanitizes the server name in the filename', () => {
    const server = makeServer({ name: 'Game With Spaces & Special!@#Chars' });
    const { filename } = exportServer(server, undefined, []);
    expect(filename).not.toMatch(/[ &!@#]/);
    expect(filename).toContain('Game_With_Spaces___Special___Chars');
  });
});
