import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { bufferZip } from '@/shared/utils/zip-export.test-helper';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { eq } from 'drizzle-orm';
import * as schema from '../../db/schema';
import { agents, games, libraryFiles, serverConfigs, serverLibraryFiles, serverScriptReviews, servers } from '../../db/schema';
import {
  SERVER_ARCHIVE_UPLOAD_DIR,
  SERVER_CONFIG_UPLOAD_DIR,
  serverArchiveUrlToPath,
  serverConfigUrlToPath,
} from '../../middleware/upload';
import { BadRequestError } from '../../shared/errors';
import { env } from '@/config';
import { generateHeadlessCode } from '../mcp/blockly-compiler';
import { LIBRARY_FILES_DIR } from '../library-files/library-files.storage';
import { libraryFileDownloadUrl } from './servers.config';
import type { ServerConfigField } from './servers.config';

// importServerFromPath writes rows through the db singleton. Swap it for an
// isolated in-memory database (real schema, real migrations) so the import can
// be exercised end to end without touching the developer's database file.
const sqlite = new Database(':memory:');
sqlite.run('PRAGMA foreign_keys = ON;');
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../db/migrations') });

mock.module('../../db/client', () => ({ db }));

const { exportServer, importServer, importServerFromPath, loadServerForExport } = await import('./servers.export');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'server-import-test-'));
const GAME_ID = '95426a01-2fae-42ae-b76a-98c40f81fa67';
const ARCHIVE_BYTES = Buffer.from('server-archive-contents');
const CONFIG_BYTES = Buffer.from('cfg-content');
const createdFiles: string[] = [];

function buildZip(entries: Record<string, Buffer | string>): Buffer {
  const zip = new AdmZip();
  for (const [name, data] of Object.entries(entries)) {
    zip.addFile(name, Buffer.isBuffer(data) ? data : Buffer.from(data));
  }
  return zip.toBuffer();
}

function writeZip(name: string, entries: Record<string, Buffer | string>): string {
  const filePath = path.join(TMP_ROOT, name);
  fs.writeFileSync(filePath, buildZip(entries));
  return filePath;
}

function listDir(dir: string): string[] {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('Expected the promise to reject, but it resolved');
}

describe('importServerFromPath', () => {
  beforeEach(async () => {
    await db.delete(serverConfigs);
    await db.delete(servers);
    await db.delete(libraryFiles);
    await db.delete(games);
    await db.delete(agents);
    await db.insert(games).values({ id: GAME_ID, name: 'Test Game', type: 'fps' });
  });

  afterEach(() => {
    for (const file of createdFiles) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    }
    createdFiles.length = 0;
  });

  afterAll(() => {
    sqlite.close();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  });

  it('does not trust pinned provenance supplied by a manifest', async () => {
    const zipPath = writeZip('untrusted-provenance.zip', {
      'game-server.json': JSON.stringify({
        name: 'Imported server', gameId: GAME_ID,
        sourceRepoGeneration: 'untrusted', sourceRevision: 7, sourceRevisionDigest: 'untrusted',
      }),
    });
    const imported = await importServerFromPath(zipPath, { sourceRepoId: 42, sourceServerId: 'remote-server', agentIdMode: 'ignore' });
    expect(imported).toMatchObject({
      sourceRepoId: 42, sourceServerId: 'remote-server',
      sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
    });
  });

  it('rejects assigned imports with conflicting ports and permits distinct ports', async () => {
    const host = db.insert(agents).values({ name: 'Import host', os: 'linux', ip: '127.0.0.1' }).returning().get()!;
    db.insert(servers).values({ name: 'Existing', gameId: GAME_ID, agentId: host.id,
      serverPort: 27015, queryPort: 27016 }).run();
    const conflicting = writeZip('conflicting-ports.zip', {
      'game-server.json': JSON.stringify({ id: 1, name: 'Conflict', gameId: GAME_ID, agentId: host.id,
        serverPort: 27017, queryPort: 27016 }),
    });
    await expect(importServerFromPath(conflicting)).rejects.toThrow('Port 27016');
    const distinct = writeZip('distinct-ports.zip', {
      'game-server.json': JSON.stringify({ id: 2, name: 'Distinct', gameId: GAME_ID, agentId: host.id,
        serverPort: 27017, queryPort: 27018 }),
    });
    expect((await importServerFromPath(distinct)).agentId).toBe(host.id);
  });

  it('round trips portable references and remaps scripts without overwriting a mismatch', async () => {
    const libraryBytes = buildZip({ 'tools.txt': 'portable tools' });
    const storedFilename = `${crypto.randomUUID()}.zip`;
    fs.mkdirSync(LIBRARY_FILES_DIR, { recursive: true });
    const libraryPath = path.join(LIBRARY_FILES_DIR, storedFilename);
    fs.writeFileSync(libraryPath, libraryBytes);
    createdFiles.push(libraryPath);
    fs.mkdirSync(SERVER_CONFIG_UPLOAD_DIR, { recursive: true });
    const configFilename = `${crypto.randomUUID()}.cfg`;
    const configPath = path.join(SERVER_CONFIG_UPLOAD_DIR, configFilename);
    fs.writeFileSync(configPath, CONFIG_BYTES);
    createdFiles.push(configPath);
    const configUrl = `/uploads/servers/configs/${configFilename}`;

    const [file] = await db.insert(libraryFiles).values({
      name: 'Tools', description: 'Portable tools', os: 'any', originalFilename: 'tools.zip',
      storedFilename, size: libraryBytes.length,
    }).returning();
    const workspace = { blocks: { languageVersion: 0, blocks: [{
      type: 'start_block', next: { block: {
        type: 'download_library_file', fields: { LIBRARY_FILE_ID: String(file!.id) },
        next: { block: { type: 'download_server_config', fields: { CONFIG_NAME: 'Server Config' } } },
      } },
    }] } };
    const sourceContext = {
      serverLibraryFiles: [{ id: file!.id, name: file!.name, originalFilename: file!.originalFilename }],
      serverConfigs: [{ name: 'Server Config', url: configUrl }],
      serverConfigFields: [],
    };
    const operations = ['install', 'uninstall', 'play', 'stop', 'query'] as const;
    const scripts = Object.fromEntries(operations.flatMap(operation => [
      [operation, generateHeadlessCode(workspace, sourceContext, operation)],
      [`${operation}Blockly`, workspace],
    ]));
    const sourceLibraryUrl = new URL(`${env.API_PREFIX}/library-files/${file!.id}/download`, 'http://source.example').toString();
    const libraryConfigFields: ServerConfigField[] = [{ key: 'tools', type: 'library-file' }];
    const [original] = await db.insert(servers).values({
      name: 'Portable', gameId: GAME_ID, ...scripts,
      serverConfig: { tools: sourceLibraryUrl }, serverConfigFields: libraryConfigFields,
    }).returning();
    await db.insert(serverLibraryFiles).values({ serverId: original!.id, libraryFileId: file!.id });
    const [config] = await db.insert(serverConfigs).values({
      serverId: original!.id, name: 'Server Config', filename: 'server.cfg', path: configPath,
      url: configUrl, size: CONFIG_BYTES.length,
    }).returning();

    const prepared = await loadServerForExport(original!.id);
    let buffer: Buffer;
    try {
      ({ buffer } = await bufferZip(exportServer(prepared.server, prepared.game, prepared.configs, prepared.libraryFiles)));
    } finally {
      await prepared.libraryFiles.release();
    }
    const zip = new AdmZip(buffer);
    const manifest = JSON.parse(zip.getEntry('game-server.json')!.getData().toString());
    const entry = manifest.libraryFiles.items[0].path;
    expect(manifest.fileReferences).toEqual({
      version: 1,
      libraryFiles: [{ sourceId: file!.id, entry }],
      serverConfigLibraryFiles: [{ key: 'tools', sourceId: file!.id, sourceUrl: sourceLibraryUrl, entry }],
      configs: [{ name: 'Server Config', sourceUrl: configUrl, entry: 'configs/server.cfg' }],
    });
    expect(zip.getEntry(entry)!.getData()).toEqual(libraryBytes);
    expect(zip.getEntry('configs/server.cfg')!.getData()).toEqual(CONFIG_BYTES);
    const zipPath = path.join(TMP_ROOT, 'portable.zip');
    await Bun.write(zipPath, buffer);
    const imported = await importServerFromPath(zipPath, { sourceRepoId: 42, sourceServerId: String(original!.id), agentIdMode: 'ignore' });
    expect(imported.sourceRepoId).toBe(42);
    expect(imported.sourceServerId).toBe(String(original!.id));
    expect(imported.agentId).toBeNull();
    expect(imported.serverConfigFields).toEqual(libraryConfigFields);
    const importedReviews = db.select().from(serverScriptReviews).where(eq(serverScriptReviews.serverId, imported.id)).all();
    expect(importedReviews).toHaveLength(5);
    expect(importedReviews.every(review => !review.needsReview && !!review.reviewedRevision)).toBe(true);
    const [importedConfig] = await db.select().from(serverConfigs).where(eq(serverConfigs.serverId, imported.id));
    const [link] = await db.select().from(serverLibraryFiles).where(eq(serverLibraryFiles.serverId, imported.id));
    const [importedFile] = await db.select().from(libraryFiles).where(eq(libraryFiles.id, link!.libraryFileId));
    const importedConfigPath = serverConfigUrlToPath(importedConfig!.url)!;
    const importedLibraryPath = path.join(LIBRARY_FILES_DIR, importedFile!.storedFilename);
    createdFiles.push(importedConfigPath, importedLibraryPath);
    expect(imported.id).not.toBe(original!.id);
    expect(importedConfig!.id).not.toBe(config!.id);
    expect(importedConfig!.url).not.toBe(configUrl);
    expect(importedFile!.id).not.toBe(file!.id);
    expect(imported.serverConfig).toEqual({
      tools: libraryFileDownloadUrl(importedFile!.id, env.API_PREFIX, env.APP_URL),
    });
    expect(importedFile!.storedFilename).not.toBe(storedFilename);
    expect(fs.readFileSync(importedConfigPath)).toEqual(CONFIG_BYTES);
    expect(fs.readFileSync(importedLibraryPath).equals(libraryBytes)).toBe(true);
    const destinationContext = {
      ...sourceContext,
      serverLibraryFiles: [{ id: importedFile!.id, name: importedFile!.name, originalFilename: importedFile!.originalFilename }],
      serverConfigs: [{ name: 'Server Config', url: importedConfig!.url }],
    };
    const expectedWorkspace = structuredClone(workspace);
    expectedWorkspace.blocks.blocks[0]!.next.block.fields.LIBRARY_FILE_ID = String(importedFile!.id);
    for (const operation of operations) {
      expect(imported[`${operation}Blockly`]).toEqual(expectedWorkspace);
      expect(imported[operation]).toBe(generateHeadlessCode(expectedWorkspace, destinationContext, operation));
      expect(imported[operation]).toContain(`downloadLibraryFile("${importedFile!.id}"`);
      expect(imported[operation]).toContain(importedConfig!.url);
      expect(imported[operation]).not.toContain(configUrl);
    }

    manifest.query = 'custom query script';
    zip.updateFile('game-server.json', Buffer.from(JSON.stringify(manifest)));
    const mismatchPath = path.join(TMP_ROOT, 'portable-mismatch.zip');
    await Bun.write(mismatchPath, zip.toBuffer());
    const mismatch = await importServerFromPath(mismatchPath);
    const [mismatchConfig] = await db.select().from(serverConfigs).where(eq(serverConfigs.serverId, mismatch.id));
    const [mismatchLink] = await db.select().from(serverLibraryFiles).where(eq(serverLibraryFiles.serverId, mismatch.id));
    const [mismatchFile] = await db.select().from(libraryFiles).where(eq(libraryFiles.id, mismatchLink!.libraryFileId));
    createdFiles.push(serverConfigUrlToPath(mismatchConfig!.url)!, path.join(LIBRARY_FILES_DIR, mismatchFile!.storedFilename));
    expect(mismatch.query).toBe('custom query script');
    expect(mismatch.queryBlockly).toEqual(workspace);
    expect(mismatch.install).toContain(`downloadLibraryFile("${mismatchFile!.id}"`);
    const mismatchReviews = db.select().from(serverScriptReviews).where(eq(serverScriptReviews.serverId, mismatch.id)).all();
    expect(mismatchReviews.find(review => review.operation === 'query')?.needsReview).toBe(true);
    expect(mismatchReviews.find(review => review.operation === 'install')?.needsReview).toBe(false);
  });

  it('marks legacy references and code-only downloads for review without changing scripts', async () => {
    const workspace = { blocks: { blocks: [{ type: 'download_library_file', id: 'legacy', fields: { LIBRARY_FILE_ID: '7' } }] } };
    const zipPath = writeZip('legacy-references.zip', {
      'game-server.json': JSON.stringify({ name: 'Legacy server', gameId: GAME_ID, install: 'old script', installBlockly: workspace, play: 'await downloadServerConfig("old");' }),
    });
    const imported = await importServerFromPath(zipPath);
    expect(imported.install).toBe('old script');
    expect(imported.installBlockly).toEqual(workspace);
    expect(imported.play).toBe('await downloadServerConfig("old");');
    const reviews = db.select().from(serverScriptReviews).where(eq(serverScriptReviews.serverId, imported.id)).all();
    expect(reviews.find(review => review.operation === 'install')?.needsReview).toBe(true);
    expect(reviews.find(review => review.operation === 'play')?.needsReview).toBe(true);
  });

  it('rejects malformed file mappings without leaving rows or extracted files', async () => {
    const libraryBytes = buildZip({ 'tools.txt': 'portable tools' });
    const entry = `library-files/${crypto.randomUUID()}.zip`;
    const missingEntry = `library-files/${crypto.randomUUID()}.zip`;
    const configReference = { name: 'Server Config', sourceUrl: '/uploads/servers/configs/original.cfg', entry: 'configs/server.cfg' };
    const libraryReference = { sourceId: 7, entry };
    const manifest = {
      name: 'Invalid mappings', gameId: GAME_ID,
      libraryFiles: { version: 1, items: [{ path: entry, name: 'Tools', description: 'Portable tools', os: 'any', originalFilename: 'tools.zip', size: libraryBytes.length }] },
      configs: [{ name: 'Server Config', filename: 'server.cfg', size: CONFIG_BYTES.length }],
    };
    const cases = [
      { references: { version: 1, libraryFiles: [{ sourceId: 7, entry: missingEntry }], configs: [configReference] }, message: 'Library file references do not match the manifest' },
      { references: { version: 1, libraryFiles: [], configs: [configReference] }, message: 'Library file references do not match the manifest' },
      { references: { version: 1, libraryFiles: [libraryReference], configs: [{ ...configReference, name: 'Wrong name' }] }, message: 'Config file references do not match the manifest' },
      { references: { version: 1, libraryFiles: [libraryReference], configs: [{ ...configReference, entry: 'configs/missing.cfg' }] }, message: 'Config file references do not match the manifest' },
      { references: { version: 1, libraryFiles: [libraryReference, libraryReference], configs: [configReference] }, message: 'Invalid game-server.json' },
      { references: { version: 1, libraryFiles: [libraryReference], configs: [configReference, { ...configReference, entry: 'configs/other.cfg' }] }, message: 'Invalid game-server.json' },
    ];
    const librariesBefore = listDir(LIBRARY_FILES_DIR);
    const configsBefore = listDir(SERVER_CONFIG_UPLOAD_DIR);
    for (const { references, message } of cases) {
      const zipPath = writeZip('invalid-file-references.zip', {
        'game-server.json': JSON.stringify({ ...manifest, fileReferences: references }),
        [entry]: libraryBytes,
        'configs/server.cfg': CONFIG_BYTES,
      });
      await expect(importServerFromPath(zipPath)).rejects.toThrow(message);
      expect(await db.select().from(servers)).toHaveLength(0);
      expect(await db.select().from(serverConfigs)).toHaveLength(0);
      expect(await db.select().from(libraryFiles)).toHaveLength(0);
      expect(await db.select().from(serverLibraryFiles)).toHaveLength(0);
      expect(listDir(LIBRARY_FILES_DIR)).toEqual(librariesBefore);
      expect(listDir(SERVER_CONFIG_UPLOAD_DIR)).toEqual(configsBefore);
    }
  });

  it('rejects library-file config values without an exact portable mapping', async () => {
    const libraryBytes = buildZip({ 'tools.txt': 'portable tools' });
    const entry = `library-files/${crypto.randomUUID()}.zip`;
    const sourceUrl = `http://source.example${env.API_PREFIX}/library-files/7/download`;
    const libraryReference = { sourceId: 7, entry };
    const manifest = {
      name: 'Unmapped config', gameId: GAME_ID,
      serverConfig: { tools: sourceUrl },
      serverConfigFields: [{ key: 'tools', type: 'library-file' }],
      libraryFiles: { version: 1, items: [{ path: entry, name: 'Tools', description: 'Portable tools', os: 'any', originalFilename: 'tools.zip', size: libraryBytes.length }] },
    };
    const cases = [
      { fileReferences: undefined },
      { fileReferences: {
        version: 1, libraryFiles: [libraryReference], configs: [],
        serverConfigLibraryFiles: [{ key: 'tools', sourceId: 7, sourceUrl: `${env.APP_URL}${env.API_PREFIX}/library-files/8/download`, entry }],
      } },
    ];
    const filesBefore = listDir(LIBRARY_FILES_DIR);
    for (const extra of cases) {
      const zipPath = writeZip('unmapped-server-config.zip', {
        'game-server.json': JSON.stringify({ ...manifest, ...extra }),
        [entry]: libraryBytes,
      });
      await expect(importServerFromPath(zipPath)).rejects.toThrow('Server configuration library file references do not match the manifest');
      expect(await db.select().from(servers)).toHaveLength(0);
      expect(await db.select().from(libraryFiles)).toHaveLength(0);
      expect(await db.select().from(serverLibraryFiles)).toHaveLength(0);
      expect(listDir(LIBRARY_FILES_DIR)).toEqual(filesBefore);
    }
  });

  it('round trips a dedicated Steam app ID through the export and local or repo import path', async () => {
    const [original] = await db.insert(servers).values({
      name: 'Steam server', gameId: GAME_ID, steamAppId: '1234567890',
    }).returning();
    const { buffer } = await bufferZip(exportServer(original!, { id: GAME_ID, name: 'Test Game' }, []));
    const manifest = JSON.parse(new AdmZip(buffer).getEntry('game-server.json')!.getData().toString());
    expect(manifest.steamAppId).toBe('1234567890');
    const zipPath = path.join(TMP_ROOT, 'steam-round-trip.zip');
    await Bun.write(zipPath, buffer);
    for (const options of [{}, { sourceRepoId: 42, sourceServerId: 'remote-1', agentIdMode: 'ignore' as const }]) {
      const imported = await importServerFromPath(zipPath, options);
      expect(imported.steamAppId).toBe('1234567890');
      expect((await db.select().from(servers).where(eq(servers.id, imported.id)))[0]!.steamAppId).toBe('1234567890');
    }
  });

  it('imports absent or null IDs as null and rejects malformed IDs without inserting', async () => {
    for (const steamAppId of [undefined, null]) {
      const zipPath = writeZip('legacy-steam.zip', {
        'game-server.json': JSON.stringify({ name: 'Legacy server', gameId: GAME_ID, steamAppId }),
      });
      expect((await importServerFromPath(zipPath)).steamAppId).toBeNull();
    }
    const count = (await db.select().from(servers)).length;
    for (const steamAppId of ['0', '01', '12345678901', 123]) {
      const zipPath = writeZip('invalid-steam.zip', {
        'game-server.json': JSON.stringify({ name: 'Invalid server', gameId: GAME_ID, steamAppId }),
      });
      await expect(importServerFromPath(zipPath)).rejects.toThrow();
      expect(await db.select().from(servers)).toHaveLength(count);
    }
  });

  it.each<{ fields: ServerConfigField[] | null }>([
    { fields: null }, { fields: [] }, { fields: [{ key: 'port', type: 'number' }] },
    { fields: [{ key: 'zero', type: 'dropdown', options: [{ name: 'Zero', value: 0 }, { name: 'Off', value: false }] }] },
  ])(
    'round trips definitions %p independently of legacy runtime values through export and import', async ({ fields }) => {
      const values = JSON.parse('{"port":"legacy mismatch","enabled":false,"zero":0,"empty":"","nil":null,"__proto__":{"own":true}}');
      const [original] = await db.insert(servers).values({
        name: 'Config round trip', gameId: GAME_ID, serverConfig: values, serverConfigFields: fields,
      }).returning();
      const { buffer } = await bufferZip(exportServer(original!, { id: GAME_ID, name: 'Test Game' }, []));
      const manifest = JSON.parse(new AdmZip(buffer).getEntry('game-server.json')!.getData().toString());
      expect(manifest.serverConfigFields).toEqual(fields);
      expect(manifest.serverConfig).toEqual(values);
      const zipPath = path.join(TMP_ROOT, 'config-round-trip.zip');
      await Bun.write(zipPath, buffer);
      const imported = await importServerFromPath(zipPath);
      expect(imported.id).not.toBe(original!.id);
      expect(imported.serverConfigFields).toEqual(fields);
      expect(imported.serverConfig).toEqual(values);
      expect(Object.hasOwn(imported.serverConfig!, '__proto__')).toBe(true);
    },
  );

  it('imports legacy manifests without definitions as null rather than explicit empty definitions', async () => {
    const zipPath = writeZip('legacy-config.zip', {
      'game-server.json': JSON.stringify({ name: 'Legacy config', gameId: GAME_ID, serverConfig: { port: 42 } }),
    });
    const imported = await importServerFromPath(zipPath);
    expect(imported.serverConfigFields).toBeNull();
    expect(imported.description).toBeNull();
    expect(imported.serverConfig).toEqual({ port: 42 });
  });

  it('rejects invalid definitions before creating any server rows', async () => {
    const zipPath = writeZip('invalid-fields.zip', {
      'game-server.json': JSON.stringify({ name: 'Invalid config', gameId: GAME_ID, serverConfigFields: [
        { key: 'port', type: 'number' }, { key: 'port', type: 'text' },
      ] }),
    });
    await expect(importServerFromPath(zipPath)).rejects.toBeInstanceOf(BadRequestError);
    expect(await db.select().from(servers)).toHaveLength(0);
  });

  it('records provenance and imports unassigned with agentIdMode ignore', async () => {
    const manifest = {
      id: 1,
      name: 'Remote Server',
      description: 'A server for weekend matches.',
      gameId: GAME_ID,
      agentId: 999,
      archive_filename: 'archive/server-archive.zip',
      configs: [
        {
          name: 'Server Config',
          description: null,
          filename: 'server.cfg',
          size: CONFIG_BYTES.length,
        },
      ],
    };
    const zipPath = writeZip('with-archive.zip', {
      'game-server.json': JSON.stringify(manifest),
      'archive/server-archive.zip': ARCHIVE_BYTES,
      'configs/server.cfg': CONFIG_BYTES,
    });

    const server = await importServerFromPath(zipPath, {
      sourceRepoId: 42,
      sourceServerId: 'remote-1',
      agentIdMode: 'ignore',
    });

    expect(server.sourceRepoId).toBe(42);
    expect(server.sourceServerId).toBe('remote-1');
    expect(server.agentId).toBeNull();
    expect(server.gameId).toBe(GAME_ID);
    expect(server.name).toBe('Remote Server');
    expect(server.description).toBe(manifest.description);
    expect(server.status).toBe('stopped');
    expect(server.installStatus).toBe('idle');
    expect(server.isInstalled).toBe(false);
    expect(server.pid).toBeNull();
    expect(server.archive).toMatch(/^\/uploads\/servers\/archives\/[0-9a-f-]{36}\.zip$/);
    expect(server.archiveChecksum).toBe(
      crypto.createHash('sha256').update(ARCHIVE_BYTES).digest('hex'),
    );

    const archivePath = serverArchiveUrlToPath(server.archive!);
    expect(archivePath).not.toBeNull();
    expect(fs.existsSync(archivePath!)).toBe(true);
    createdFiles.push(archivePath!);

    const configs = await db
      .select()
      .from(serverConfigs)
      .where(eq(serverConfigs.serverId, server.id));
    expect(configs).toHaveLength(1);
    expect(configs[0]!.filename).toBe('server.cfg');
    expect(configs[0]!.name).toBe('Server Config');
    expect(configs[0]!.size).toBe(CONFIG_BYTES.length);

    const configPath = serverConfigUrlToPath(configs[0]!.url);
    expect(configPath).not.toBeNull();
    expect(fs.existsSync(configPath!)).toBe(true);
    createdFiles.push(configPath!);

    const [row] = await db.select().from(servers).where(eq(servers.id, server.id)).limit(1);
    expect(row!.sourceRepoId).toBe(42);
    expect(row!.sourceServerId).toBe('remote-1');
  });

  it('resolves an existing agent id by default and records no provenance', async () => {
    const [agent] = await db
      .insert(agents)
      .values({ name: 'Agent 1', os: 'linux', ip: '10.0.0.1' })
      .returning();
    const manifest = { id: 1, name: 'Remote Server', gameId: GAME_ID, agentId: agent!.id };
    const zipPath = writeZip('resolve-agent.zip', {
      'game-server.json': JSON.stringify(manifest),
    });

    const server = await importServerFromPath(zipPath);

    expect(server.agentId).toBe(agent!.id);
    expect(server.sourceRepoId).toBeNull();
    expect(server.sourceServerId).toBeNull();
  });

  it('imports unassigned when the agent id does not exist locally', async () => {
    const manifest = { id: 1, name: 'Remote Server', gameId: GAME_ID, agentId: 9999 };
    const zipPath = writeZip('missing-agent.zip', {
      'game-server.json': JSON.stringify(manifest),
    });

    const server = await importServerFromPath(zipPath);

    expect(server.agentId).toBeNull();
  });

  it('resolves the game by name when gameId is absent', async () => {
    const manifest = { id: 1, name: 'Remote Server', game_name: 'Test Game' };
    const zipPath = writeZip('by-name.zip', {
      'game-server.json': JSON.stringify(manifest),
    });

    const server = await importServerFromPath(zipPath);

    expect(server.gameId).toBe(GAME_ID);
  });

  it('rejects an import whose game is missing and leaves nothing behind', async () => {
    const manifest = { id: 1, name: 'Remote Server', gameId: 'missing-game', game_name: null };
    const zipPath = writeZip('missing-game.zip', {
      'game-server.json': JSON.stringify(manifest),
    });

    const archivesBefore = listDir(SERVER_ARCHIVE_UPLOAD_DIR);
    const configsBefore = listDir(SERVER_CONFIG_UPLOAD_DIR);

    const err = await catchError(importServerFromPath(zipPath));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('The game for this server does not exist');

    expect(await db.select().from(servers)).toHaveLength(0);
    expect(await db.select().from(serverConfigs)).toHaveLength(0);
    expect(listDir(SERVER_ARCHIVE_UPLOAD_DIR)).toEqual(archivesBefore);
    expect(listDir(SERVER_CONFIG_UPLOAD_DIR)).toEqual(configsBefore);
  });

  it('rejects a file that is not a zip archive', async () => {
    const filePath = path.join(TMP_ROOT, 'not-a.zip');
    fs.writeFileSync(filePath, 'plain text');

    const err = await catchError(importServerFromPath(filePath));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Invalid ZIP file');
  });

  it('rejects a zip without game-server.json', async () => {
    const zipPath = writeZip('no-manifest.zip', { 'other.txt': 'hi' });

    const err = await catchError(importServerFromPath(zipPath));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Import zip is missing game-server.json');
  });

  it('rejects an oversized manifest before parsing', async () => {
    const manifest = {
      id: 1,
      name: 'Remote Server',
      gameId: GAME_ID,
      // Passthrough field used to push the manifest past the size cap.
      padding: 'a'.repeat(1_000_001),
    };
    const zipPath = writeZip('huge-manifest.zip', {
      'game-server.json': JSON.stringify(manifest),
    });

    const err = await catchError(importServerFromPath(zipPath));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('game-server.json is too large');
    expect(await db.select().from(servers)).toHaveLength(0);
  });

  it('enforces the per-entry cap passed by remote imports', async () => {
    const manifest = {
      id: 1,
      name: 'Remote Server',
      gameId: GAME_ID,
      archive_filename: 'archive/server-archive.zip',
    };
    const zipPath = writeZip('over-cap.zip', {
      'game-server.json': JSON.stringify(manifest),
      'archive/server-archive.zip': Buffer.alloc(100, 1),
    });

    const archivesBefore = listDir(SERVER_ARCHIVE_UPLOAD_DIR);
    const err = await catchError(
      importServerFromPath(zipPath, { maxEntryBytes: 10, maxTotalBytes: 10 }),
    );
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Import zip contents exceed the maximum allowed size');
    expect(await db.select().from(servers)).toHaveLength(0);
    expect(listDir(SERVER_ARCHIVE_UPLOAD_DIR)).toEqual(archivesBefore);
  });

  it('removes extracted files and the server row when config extraction fails', async () => {
    const manifest = {
      id: 1,
      name: 'Remote Server',
      gameId: GAME_ID,
      archive_filename: 'archive/server-archive.zip',
      configs: [{ name: 'Good Config', filename: 'good.cfg', size: CONFIG_BYTES.length }],
    };
    const zipPath = writeZip('bad-config.zip', {
      'game-server.json': JSON.stringify(manifest),
      'archive/server-archive.zip': ARCHIVE_BYTES,
      'configs/good.cfg': CONFIG_BYTES,
      'configs/..evil.cfg': 'evil',
    });

    const archivesBefore = listDir(SERVER_ARCHIVE_UPLOAD_DIR);
    const configsBefore = listDir(SERVER_CONFIG_UPLOAD_DIR);

    const err = await catchError(importServerFromPath(zipPath));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Import zip contains an invalid config entry');

    expect(await db.select().from(servers)).toHaveLength(0);
    expect(await db.select().from(serverConfigs)).toHaveLength(0);
    expect(listDir(SERVER_ARCHIVE_UPLOAD_DIR)).toEqual(archivesBefore);
    expect(listDir(SERVER_CONFIG_UPLOAD_DIR)).toEqual(configsBefore);
  });

  it('importServer deletes the uploaded file after importing', async () => {
    const manifest = { id: 1, name: 'Remote Server', gameId: GAME_ID };
    const zipPath = writeZip('wrapper.zip', {
      'game-server.json': JSON.stringify(manifest),
    });

    const server = await importServer({ path: zipPath } as unknown as Express.Multer.File);

    expect(server.id).toBeGreaterThan(0);
    expect(fs.existsSync(zipPath)).toBe(false);
  });
});
