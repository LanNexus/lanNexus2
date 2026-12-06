import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import type { Repo, Server, ServerConfig } from '../../db/schema';

if (process.env.SERVER_PROXY_TEST_CHILD !== '1') {
  it('runs server proxy contracts with private storage, a bounded upload cap and a migrated database', async () => {
    const root = await mkdtemp('/tmp/opencode/server-proxy-');
    try {
      await mkdir(path.join(root, 'src/db'), { recursive: true });
      await symlink(new URL('../../db/migrations', import.meta.url).pathname, path.join(root, 'src/db/migrations'));
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: new URL('../../..', import.meta.url).pathname,
        env: { ...process.env, SERVER_PROXY_TEST_CHILD: '1', LAN_NEXUS_ROOT: root,
          DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', REPO_SSRF_DENY_PRIVATE: 'false',
          REPO_UPLOAD_MAX_BYTES: '8192' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 45_000);
      try {
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
        ]);
        expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await child.exited;
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60_000);
} else {
const { BadRequestError, BadGatewayError, NotFoundError } = await import('../../shared/errors');
const { env } = await import('../../config');
const { SERVER_ARCHIVE_UPLOAD_DIR, SERVER_CONFIG_UPLOAD_DIR, UPLOAD_SERVER_ARCHIVE_BASE_URL, UPLOAD_SERVER_CONFIG_BASE_URL } = await import('../../middleware/upload');
const { removeRemoteServer, uploadLocalServerToRepo } = await import('./servers.proxy');
const { exportServer } = await import('../servers/servers.export');
const { zipPlanBytes } = await import('@/shared/utils/zip-export');

function makeServer(overrides: Partial<Server> = {}): Server {
  return {
    id: 1,
    name: 'Test Server',
    description: null,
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
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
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
    path: path.join(SERVER_CONFIG_UPLOAD_DIR, 'config-1.cfg'),
    url: '/uploads/servers/configs/config-1.cfg',
    size: 11,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 1,
    name: 'Test Repo',
    baseUrl: 'http://127.0.0.1:4000',
    authToken: 'server-token',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('Expected the promise to reject, but it resolved');
}

describe('servers.proxy', () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let deadPort: number | undefined;
  let received: Array<{
    method: string;
    authorization: string | null;
    contentType: string | null;
    body: string;
  }>;
  let behavior: 'ok' | 'unauthorized' | 'forbidden' | 'not-found' | 'error' | 'invalid' | 'invalid-json';
  const createdFiles: string[] = [];

  beforeAll(() => {
    received = [];
    behavior = 'ok';

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = await req.text();
        received.push({
          method: req.method,
          authorization: req.headers.get('authorization'),
          contentType: req.headers.get('content-type'),
          body,
        });

        if (behavior === 'unauthorized') return new Response('nope', { status: 401 });
        if (behavior === 'forbidden') return new Response('nope', { status: 403 });
        if (behavior === 'not-found') return new Response('missing', { status: 404 });
        if (behavior === 'error') return new Response('bad', { status: 500 });

        if (req.method === 'DELETE') return new Response(null, { status: 204 });
        if (behavior === 'invalid-json') return new Response('not json', { status: 200 });
        if (behavior === 'invalid') {
          return new Response(JSON.stringify({ unexpected: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }

        return new Response(JSON.stringify({ id: 'srv-1', name: 'Remote Server' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    const dead = Bun.serve({ port: 0, fetch: () => new Response('x') });
    deadPort = dead.port;
    dead.stop(true);
  });

  afterAll(() => {
    server.stop(true);
    for (const file of createdFiles) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    }
  });

  function trackArchive(filename: string, content: string): string {
    const filePath = path.join(SERVER_ARCHIVE_UPLOAD_DIR, filename);
    fs.mkdirSync(SERVER_ARCHIVE_UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(filePath, content);
    createdFiles.push(filePath);
    return filePath;
  }

  function trackConfig(content: string): ServerConfig {
    const filename = `${crypto.randomUUID()}.cfg`;
    const filePath = path.join(SERVER_CONFIG_UPLOAD_DIR, filename);
    fs.mkdirSync(SERVER_CONFIG_UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(filePath, content);
    createdFiles.push(filePath);
    return makeConfig({ filename, path: filePath, url: `${UPLOAD_SERVER_CONFIG_BASE_URL}/${filename}`, size: Buffer.byteLength(content) });
  }

  describe('uploadLocalServerToRepo', () => {
    it('uploads the export with the token and returns the remote detail', async () => {
      behavior = 'ok';
      const result = await uploadLocalServerToRepo(
        makeRepo({ baseUrl }),
        makeServer(),
        { id: 'game-uuid', name: 'Test Game' },
        [],
      );

      expect(result.id).toBe('srv-1');
      expect(result.name).toBe('Remote Server');

      const last = received.at(-1);
      expect(last?.method).toBe('POST');
      expect(last?.authorization).toBe('Bearer server-token');
      expect(last?.contentType).toContain('multipart/form-data');
      expect(last?.body).toContain('Test_Server-1.zip');
      expect(last?.body).toContain('game-server.json');
    });

    it('rejects when the repository has no token configured', async () => {
      const err = await catchError(
        uploadLocalServerToRepo(makeRepo({ baseUrl, authToken: null }), makeServer(), undefined, []),
      );
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository has no auth token configured');
    });

    it('rejects combined file sizes over the upload limit', async () => {
      const cap = env.REPO_UPLOAD_MAX_BYTES;
      const configs = [trackConfig('a'.repeat(5000)), trackConfig('b'.repeat(5000))];
      for (const config of configs) expect(zipPlanBytes(exportServer(makeServer(), undefined, [config]))).toBeLessThan(cap);
      const requestCount = received.length;
      const err = await catchError(
        uploadLocalServerToRepo(makeRepo({ baseUrl }), makeServer(), undefined, configs),
      );
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Export exceeds the transfer size limit');
      expect(received).toHaveLength(requestCount);
    });

    it('counts a real archive file towards the upload limit', async () => {
      const cap = env.REPO_UPLOAD_MAX_BYTES;
      const filename = '6f9619ff-8b86-d011-b42d-00c04fc964ff.zip';
      const archivePath = trackArchive(filename, 'x'.repeat(5000));
      const server = makeServer({ archive: `${UPLOAD_SERVER_ARCHIVE_BASE_URL}/${filename}` });
      const config = trackConfig('y'.repeat(5000));
      expect(zipPlanBytes(exportServer(server, undefined, []))).toBeLessThan(cap);
      expect(zipPlanBytes(exportServer(makeServer(), undefined, [config]))).toBeLessThan(cap);
      const requestCount = received.length;

      const err = await catchError(
        uploadLocalServerToRepo(makeRepo({ baseUrl }), server, undefined, [config]),
      );
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Export exceeds the transfer size limit');
      expect(received).toHaveLength(requestCount);
      expect(fs.existsSync(archivePath)).toBe(true);
    });

    it('budgets actual config bytes rather than stale recorded sizes and still skips missing or unresolved legacy files', async () => {
      behavior = 'ok';
      const actual = trackConfig('small real config');
      const stale = { ...actual, size: env.REPO_UPLOAD_MAX_BYTES * 2 };
      const missing = makeConfig({ filename: `${crypto.randomUUID()}.cfg`,
        url: `${UPLOAD_SERVER_CONFIG_BASE_URL}/${crypto.randomUUID()}.cfg`, size: env.REPO_UPLOAD_MAX_BYTES * 2 });
      const unresolved = makeConfig({ filename: 'unresolved.cfg', url: 'https://example.invalid/config.cfg', size: env.REPO_UPLOAD_MAX_BYTES * 2 });
      const plan = exportServer(makeServer(), undefined, [stale, missing, unresolved]);
      expect(plan.entries.filter(entry => entry.name.startsWith('configs/')).map(entry => entry.name)).toEqual([`configs/${actual.filename}`]);
      expect(zipPlanBytes(plan)).toBeLessThan(env.REPO_UPLOAD_MAX_BYTES);
      const requestCount = received.length;
      const result = await uploadLocalServerToRepo(makeRepo({ baseUrl }), makeServer(), undefined, [stale, missing, unresolved]);
      expect(result.id).toBe('srv-1');
      expect(received).toHaveLength(requestCount + 1);
      const understated = [trackConfig('a'.repeat(5000)), trackConfig('b'.repeat(5000))].map(config => ({ ...config, size: 0 }));
      await expect(uploadLocalServerToRepo(makeRepo({ baseUrl }), makeServer(), undefined, understated)).rejects.toThrow('Export exceeds the transfer size limit');
      expect(received).toHaveLength(requestCount + 1);
    });

    it('maps a repo 401 to a client-actionable error', async () => {
      behavior = 'unauthorized';
      const err = await catchError(
        uploadLocalServerToRepo(makeRepo({ baseUrl }), makeServer(), undefined, []),
      );
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository rejected the auth token');
    });

    it('maps a repo 403 to a client-actionable error', async () => {
      behavior = 'forbidden';
      const err = await catchError(
        uploadLocalServerToRepo(makeRepo({ baseUrl }), makeServer(), undefined, []),
      );
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository rejected the auth token');
    });

    it('maps a repo 404 to a bad gateway error', async () => {
      behavior = 'not-found';
      const err = await catchError(
        uploadLocalServerToRepo(makeRepo({ baseUrl }), makeServer(), undefined, []),
      );
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository returned 404 for the upload');
    });

    it('maps a repo 500 to a bad gateway error', async () => {
      behavior = 'error';
      const err = await catchError(
        uploadLocalServerToRepo(makeRepo({ baseUrl }), makeServer(), undefined, []),
      );
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository returned 500 for the upload');
    });

    it('rejects an upload response without a usable id and name', async () => {
      behavior = 'invalid';
      const err = await catchError(
        uploadLocalServerToRepo(makeRepo({ baseUrl }), makeServer(), undefined, []),
      );
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository returned an invalid upload response');
    });

    it('rejects a non-JSON upload response', async () => {
      behavior = 'invalid-json';
      const err = await catchError(
        uploadLocalServerToRepo(makeRepo({ baseUrl }), makeServer(), undefined, []),
      );
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository returned an invalid upload response');
    });

    it('maps an unreachable repo to a bad gateway error', async () => {
      const err = await catchError(
        uploadLocalServerToRepo(
          makeRepo({ baseUrl: `http://127.0.0.1:${deadPort ?? 0}` }),
          makeServer(),
          undefined,
          [],
        ),
      );
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository is unreachable');
    });
  });

  describe('removeRemoteServer', () => {
    it('deletes with the token and resolves', async () => {
      behavior = 'ok';
      await removeRemoteServer(makeRepo({ baseUrl }), 'srv-1');

      const last = received.at(-1);
      expect(last?.method).toBe('DELETE');
      expect(last?.authorization).toBe('Bearer server-token');
    });

    it('rejects when the repository has no token configured', async () => {
      const err = await catchError(
        removeRemoteServer(makeRepo({ baseUrl, authToken: null }), 'srv-1'),
      );
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository has no auth token configured');
    });

    it('maps a repo 404 to a not found error', async () => {
      behavior = 'not-found';
      const err = await catchError(removeRemoteServer(makeRepo({ baseUrl }), 'srv-1'));
      expect(err).toBeInstanceOf(NotFoundError);
      expect((err as Error).message).toBe('Server not found in repository');
    });

    it('maps a repo 401 to a client-actionable error', async () => {
      behavior = 'unauthorized';
      const err = await catchError(removeRemoteServer(makeRepo({ baseUrl }), 'srv-1'));
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository rejected the auth token');
    });

    it('maps a repo 403 to a client-actionable error', async () => {
      behavior = 'forbidden';
      const err = await catchError(removeRemoteServer(makeRepo({ baseUrl }), 'srv-1'));
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository rejected the auth token');
    });

    it('maps a repo 500 to a bad gateway error', async () => {
      behavior = 'error';
      const err = await catchError(removeRemoteServer(makeRepo({ baseUrl }), 'srv-1'));
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository returned 500 for the delete');
    });

    it('maps an unreachable repo to a bad gateway error', async () => {
      const err = await catchError(
        removeRemoteServer(makeRepo({ baseUrl: `http://127.0.0.1:${deadPort ?? 0}` }), 'srv-1'),
      );
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository is unreachable');
    });
  });
});
}
