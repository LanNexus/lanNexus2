import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { eq } from 'drizzle-orm';
import * as schema from '../../../db/schema';
import { games, repos, serverConfigs, servers } from '../../../db/schema';
import {
  SERVER_ARCHIVE_UPLOAD_DIR,
  SERVER_CONFIG_UPLOAD_DIR,
  serverArchiveUrlToPath,
  serverConfigUrlToPath,
} from '../../../middleware/upload';
import {
  BadRequestError,
  BadGatewayError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors';

// The importer writes rows through the db singleton and broadcasts over ws.
// Swap both for isolated fakes so the test never touches the real database,
// file uploads aside, or the real WebSocket server.
const sqlite = new Database(':memory:');
sqlite.run('PRAGMA foreign_keys = ON;');
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../../db/migrations') });

const broadcastMock = mock((_event: unknown) => {});
mock.module('../../../db/client', () => ({ db }));
mock.module('../../../ws', () => ({
  broadcast: broadcastMock,
  initWebSocketServer: () => {},
}));

const { importServerFromRepo } = await import('./servers.importer');

const REMOTE_ID = 'srv-remote-1';
const GAME_ID = '95426a01-2fae-42ae-b76a-98c40f81fa67';
const ARCHIVE_BYTES = Buffer.from('remote-server-archive-contents');
const CONFIG_BYTES = Buffer.from('server-config-contents');

const ZIP_MANIFEST = {
  id: 1,
  name: 'Remote Server',
  nameAuto: false,
  gameId: GAME_ID,
  steamAppId: '1234567890',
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
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function buildExportZip(manifest: Record<string, unknown>): Buffer {
  const zip = new AdmZip();
  zip.addFile('game-server.json', Buffer.from(JSON.stringify(manifest)));
  zip.addFile('archive/server-archive.zip', ARCHIVE_BYTES);
  zip.addFile('configs/server.cfg', CONFIG_BYTES);
  return zip.toBuffer();
}

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('Expected the promise to reject, but it resolved');
}

function listDir(dir: string): string[] {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function listTempRepoZips(): string[] {
  try {
    return fs
      .readdirSync(os.tmpdir())
      .filter((name) => name.startsWith('repo-import-') && name.endsWith('.zip'))
      .sort();
  } catch {
    return [];
  }
}

describe('importServerFromRepo', () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let zipBytes: Buffer;
  let manifestBody: unknown;
  let behavior:
    | 'ok'
    | 'manifest-404'
    | 'id-mismatch'
    | 'invalid-manifest'
    | 'invalid-json'
    | 'not-zip'
    | 'download-404';
  let repoId: number;
  const requestedPaths: string[] = [];
  const createdFiles: string[] = [];

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        requestedPaths.push(url.pathname);

        if (url.pathname.endsWith('/manifest')) {
          if (behavior === 'manifest-404') return new Response('not found', { status: 404 });
          if (behavior === 'invalid-json') return new Response('not json', { status: 200 });
          if (behavior === 'invalid-manifest') {
            return new Response(JSON.stringify({ name: 'Remote Server' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (behavior === 'id-mismatch') {
            return new Response(JSON.stringify({ id: 'a-different-id', name: 'Remote Server' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify(manifestBody), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }

        if (url.pathname.endsWith('/download')) {
          if (behavior === 'download-404') return new Response('not found', { status: 404 });
          if (behavior === 'not-zip') return new Response('this is not a zip', { status: 200 });
          return new Response(new Uint8Array(zipBytes), {
            status: 200,
            headers: { 'content-type': 'application/zip' },
          });
        }

        return new Response('not found', { status: 404 });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
    sqlite.close();
    for (const file of createdFiles) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    }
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

  beforeEach(async () => {
    behavior = 'ok';
    manifestBody = { id: REMOTE_ID, name: 'Remote Server' };
    zipBytes = buildExportZip(ZIP_MANIFEST);
    requestedPaths.length = 0;
    broadcastMock.mockClear();

    await db.delete(serverConfigs);
    await db.delete(servers);
    await db.delete(games);
    await db.delete(repos);

    await db.insert(games).values({ id: GAME_ID, name: 'Remote Game', type: 'fps' });
    const [repo] = await db
      .insert(repos)
      .values({ name: 'Test Repo', baseUrl, authToken: 'token' })
      .returning();
    repoId = repo!.id;
  });

  it('imports a server with provenance, unassigned, and its files', async () => {
    const result = (await importServerFromRepo(repoId, REMOTE_ID)) as Record<string, unknown>;

    expect(result.name).toBe('Remote Server');
    expect(result.gameId).toBe(GAME_ID);
    expect(result.steamAppId).toBe('1234567890');
    expect(result.agentId).toBeNull();
    expect(result.sourceRepoId).toBe(repoId);
    expect(result.sourceServerId).toBe(REMOTE_ID);
    expect(result.status).toBe('stopped');
    expect(result.installStatus).toBe('idle');
    expect(result.isInstalled).toBe(false);
    expect(result.archive).toMatch(/^\/uploads\/servers\/archives\/[0-9a-f-]{36}\.zip$/);
    expect(result.archiveChecksum).toBe(
      crypto.createHash('sha256').update(ARCHIVE_BYTES).digest('hex'),
    );

    const serverId = result.id as number;
    const [row] = await db.select().from(servers).where(eq(servers.id, serverId)).limit(1);
    expect(row).toBeDefined();
    expect(row!.sourceRepoId).toBe(repoId);
    expect(row!.sourceServerId).toBe(REMOTE_ID);
    expect(row!.steamAppId).toBe('1234567890');
    expect(row!.agentId).toBeNull();

    const configs = await db
      .select()
      .from(serverConfigs)
      .where(eq(serverConfigs.serverId, serverId));
    expect(configs).toHaveLength(1);
    expect(configs[0]!.filename).toBe('server.cfg');
    expect(configs[0]!.name).toBe('Server Config');
    expect(configs[0]!.size).toBe(CONFIG_BYTES.length);
    expect(configs[0]!.url).toMatch(/^\/uploads\/servers\/configs\/[0-9a-f-]{36}\.cfg$/);

    const archivePath = serverArchiveUrlToPath(result.archive as string);
    expect(archivePath).not.toBeNull();
    expect(fs.existsSync(archivePath!)).toBe(true);
    createdFiles.push(archivePath!);

    const configPath = serverConfigUrlToPath(configs[0]!.url);
    expect(configPath).not.toBeNull();
    expect(fs.existsSync(configPath!)).toBe(true);
    createdFiles.push(configPath!);

    expect(requestedPaths).toContain(`/servers/${REMOTE_ID}/manifest`);
    expect(requestedPaths).toContain(`/servers/${REMOTE_ID}/download`);

    expect(broadcastMock).toHaveBeenCalledTimes(1);
    const event = broadcastMock.mock.calls[0]![0] as {
      type: string;
      payload: Record<string, unknown>;
    };
    expect(event.type).toBe('server:created');
    expect(event.payload.id).toBe(result.id);
    expect(event.payload.steamAppId).toBe('1234567890');
    expect(event.payload.sourceRepoId).toBe(repoId);
    expect(event.payload.sourceServerId).toBe(REMOTE_ID);
  });

  it('accepts a manifest whose id is a raw integer (older repos)', async () => {
    manifestBody = { id: 1, name: 'Remote Server' };

    const result = (await importServerFromRepo(repoId, '1')) as Record<string, unknown>;

    expect(result.name).toBe('Remote Server');
    expect(result.sourceServerId).toBe('1');
  });

  it('maps a missing manifest to NotFoundError', async () => {
    behavior = 'manifest-404';
    const err = await catchError(importServerFromRepo(repoId, REMOTE_ID));
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as Error).message).toBe('Server not found in repository');
    expect(await db.select().from(servers)).toHaveLength(0);
  });

  it('rejects a manifest whose id does not match the requested server', async () => {
    behavior = 'id-mismatch';
    const err = await catchError(importServerFromRepo(repoId, REMOTE_ID));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe('Manifest id does not match the requested server');
    expect(await db.select().from(servers)).toHaveLength(0);
  });

  it('rejects a manifest that fails schema validation', async () => {
    behavior = 'invalid-manifest';
    const err = await catchError(importServerFromRepo(repoId, REMOTE_ID));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe('Invalid server manifest from repository');
  });

  it('maps invalid manifest JSON to a bad gateway error', async () => {
    behavior = 'invalid-json';
    const err = await catchError(importServerFromRepo(repoId, REMOTE_ID));
    expect(err).toBeInstanceOf(BadGatewayError);
    expect((err as Error).message).toBe('Repository returned an invalid manifest');
  });

  it('maps a missing download to NotFoundError', async () => {
    behavior = 'download-404';
    const err = await catchError(importServerFromRepo(repoId, REMOTE_ID));
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as Error).message).toBe('Server archive not found in repository');
    expect(await db.select().from(servers)).toHaveLength(0);
  });

  it('rejects a download that is not a zip archive and cleans up the temp file', async () => {
    behavior = 'not-zip';
    const tempBefore = listTempRepoZips();

    const err = await catchError(importServerFromRepo(repoId, REMOTE_ID));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Repository did not return a valid ZIP archive');
    expect(await db.select().from(servers)).toHaveLength(0);
    expect(listTempRepoZips()).toEqual(tempBefore);
  });

  it('throws NotFoundError when the repository does not exist', async () => {
    const err = await catchError(importServerFromRepo(999_999, REMOTE_ID));
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as Error).message).toBe('Repository not found');
  });

  it('rejects an import whose game does not exist and leaves nothing behind', async () => {
    zipBytes = buildExportZip({ ...ZIP_MANIFEST, gameId: 'missing-game', game_name: null });
    behavior = 'ok';

    const archivesBefore = listDir(SERVER_ARCHIVE_UPLOAD_DIR);
    const configsBefore = listDir(SERVER_CONFIG_UPLOAD_DIR);
    const tempBefore = listTempRepoZips();

    const err = await catchError(importServerFromRepo(repoId, REMOTE_ID));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('The game for this server does not exist');

    expect(await db.select().from(servers)).toHaveLength(0);
    expect(await db.select().from(serverConfigs)).toHaveLength(0);
    expect(listDir(SERVER_ARCHIVE_UPLOAD_DIR)).toEqual(archivesBefore);
    expect(listDir(SERVER_CONFIG_UPLOAD_DIR)).toEqual(configsBefore);
    expect(listTempRepoZips()).toEqual(tempBefore);
  });
});
