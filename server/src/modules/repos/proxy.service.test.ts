import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import AdmZip from 'adm-zip';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import type { Game, Repo } from '../../db/schema';

// Export preparation now reads linked attachments. Keep its real DB isolated from
// other suites' module mocks and from the developer's database and upload tree.
if (process.env.GAME_PROXY_TEST_CHILD !== '1') {
  it('runs game proxy contracts against an isolated migrated database', async () => {
    const root = await mkdtemp('/tmp/opencode/game-proxy-');
    try {
      await mkdir(path.join(root, 'src/db'), { recursive: true });
      await symlink(new URL('../../db/migrations', import.meta.url).pathname, path.join(root, 'src/db/migrations'));
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: new URL('../../..', import.meta.url).pathname,
        env: { ...process.env, GAME_PROXY_TEST_CHILD: '1', LAN_NEXUS_ROOT: root,
          DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', REPO_SSRF_DENY_PRIVATE: 'false' },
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
const { removeRemoteGame, uploadLocalGameToRepo } = await import('./proxy.service');
const { withPreparedGameExport } = await import('../games/games.export');
const { acquireTransfer, acquireTransferLease, assertTransferLease } = await import('@/shared/utils/transfer-admission');

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: '95426a01-2fae-42ae-b76a-98c40f81fa67',
    steamGridDbId: null,
    steamAppId: null,
    rawgId: null,
    igdbId: null,
    sourceRepoId: null,
    sourceGameId: null,
    sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
    name: 'Test Game',
    description: null,
    icon: null,
    logo: null,
    headerImage: null,
    imageCard: null,
    heroImage: null,
    type: 'fps',
    platform: 'archive',
    status: 'Published',
    needsKey: false,
    executable: null,
    executables: [],
    archive: null,
    gamedigType: null,
    queryPort: null,
    install: null,
    uninstall: null,
    play: null,
    join: null,
    stop: null,
    query: null,
    installBlockly: null,
    uninstallBlockly: null,
    playBlockly: null,
    joinBlockly: null,
    prePlay: null,
    prePlayBlockly: null,
    stopBlockly: null,
    queryBlockly: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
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

describe('proxy.service', () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let deadPort: number | undefined;
  let received: Array<{
    method: string;
    authorization: string | null;
    contentType: string | null;
    body: Buffer;
  }>;
  let behavior: 'ok' | 'unauthorized' | 'not-found' | 'error' | 'invalid' | 'mismatched-id';

  beforeAll(() => {
    received = [];
    behavior = 'ok';

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = Buffer.from(await req.arrayBuffer());
        received.push({
          method: req.method,
          authorization: req.headers.get('authorization'),
          contentType: req.headers.get('content-type'),
          body,
        });

        if (behavior === 'unauthorized') return new Response('nope', { status: 401 });
        if (behavior === 'not-found') return new Response('missing', { status: 404 });
        if (behavior === 'error') return new Response('bad', { status: 500 });
        if (req.method === 'DELETE') return new Response(null, { status: 204 });
        if (behavior === 'invalid') {
          return new Response(JSON.stringify({ unexpected: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }

        return new Response(
          JSON.stringify({
            id: behavior === 'mismatched-id' ? 'another-game' : makeGame().id,
            name: 'Test Game',
            icon: `${baseUrl}/games/${makeGame().id}/images/icon.png`,
            downloadUrl: `${baseUrl}/games/${makeGame().id}/download`,
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    const dead = Bun.serve({ port: 0, fetch: () => new Response('x') });
    deadPort = dead.port;
    dead.stop(true);
  });

  afterAll(() => {
    server.stop(true);
  });

  describe('uploadLocalGameToRepo', () => {
    it('uploads the export with the token and rewrites image URLs', async () => {
      behavior = 'ok';
      const result = await uploadLocalGameToRepo(makeRepo({ baseUrl }), makeGame());

      expect(result.id).toBe(makeGame().id);
      expect(result.icon).toBe(`/api/v1/repos/1/games/${makeGame().id}/images/icon.png`);

      const last = received.at(-1);
      expect(last?.method).toBe('POST');
      expect(last?.authorization).toBe('Bearer server-token');
      expect(last?.contentType).toContain('multipart/form-data');
      const boundary = last?.contentType?.match(/boundary=([^;]+)/)?.[1];
      expect(boundary).toBeDefined();
      const zipStart = last!.body.indexOf(Buffer.from('\r\n\r\n')) + 4;
      const zipEnd = last!.body.lastIndexOf(Buffer.from(`\r\n--${boundary}--\r\n`));
      const zip = new AdmZip(last!.body.subarray(zipStart, zipEnd));
      const manifest = JSON.parse(zip.getEntry('manifest.json')!.getData().toString());
      expect(manifest).not.toHaveProperty('status');
    });

    it('rejects when the server has no token configured', async () => {
      const err = await catchError(
        uploadLocalGameToRepo(makeRepo({ baseUrl, authToken: null }), makeGame()),
      );
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository has no auth token configured');
    });

    it('maps a repo 401 to a client-actionable error', async () => {
      behavior = 'unauthorized';
      const err = await catchError(uploadLocalGameToRepo(makeRepo({ baseUrl }), makeGame()));
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository rejected the auth token');
    });

    it('maps a repo 500 to a bad gateway error', async () => {
      behavior = 'error';
      const err = await catchError(uploadLocalGameToRepo(makeRepo({ baseUrl }), makeGame()));
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository returned 500 for the upload');
    });

    it('rejects an upload response without a usable id and name', async () => {
      behavior = 'invalid';
      const err = await catchError(uploadLocalGameToRepo(makeRepo({ baseUrl }), makeGame()));
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository returned an invalid upload response');
    });

    it('rejects a well-formed response identifying a different game', async () => {
      behavior = 'mismatched-id';
      const err = await catchError(uploadLocalGameToRepo(makeRepo({ baseUrl }), makeGame()));
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository returned an invalid upload response');
    });

    it('uses caller admission without releasing it and reports upload then finalization', async () => {
      behavior = 'ok';
      const lease = acquireTransferLease();
      const releaseOther = acquireTransfer();
      const phases: string[] = [];
      try {
        await uploadLocalGameToRepo(makeRepo({ baseUrl }), makeGame(), undefined, {
          lease, onPhase: phase => phases.push(phase),
        });
        expect(phases).toEqual(['uploading', 'finalizing']);
        expect(() => assertTransferLease(lease)).not.toThrow();
        expect(() => acquireTransfer()).toThrow('Transfer capacity is busy');
      } finally {
        lease.release();
        releaseOther();
      }
    });

    it('reports finalization before rejecting an invalid response', async () => {
      behavior = 'invalid';
      const phases: string[] = [];
      await expect(uploadLocalGameToRepo(makeRepo({ baseUrl }), makeGame(), undefined, {
        onPhase: phase => phases.push(phase),
      })).rejects.toThrow('Repository returned an invalid upload response');
      expect(phases).toEqual(['uploading', 'finalizing']);
    });

    it('does not report uploading or finalizing when preparation fails', async () => {
      const phases: string[] = [];
      const requestCount = received.length;
      await expect(uploadLocalGameToRepo(makeRepo({ baseUrl }), makeGame({
        icon: `/uploads/games/missing-${crypto.randomUUID()}.png`,
      }), undefined, { onPhase: phase => phases.push(phase) })).rejects.toThrow('Export source file is missing: icon');
      expect(phases).toEqual([]);
      expect(received).toHaveLength(requestCount);
    });

    it('maps an unreachable repo to a bad gateway error', async () => {
      const err = await catchError(
        uploadLocalGameToRepo(
          makeRepo({ baseUrl: `http://127.0.0.1:${deadPort ?? 0}` }),
          makeGame(),
        ),
      );
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository is unreachable');
    });
  });

  describe('removeRemoteGame', () => {
    it('deletes with the token and resolves', async () => {
      behavior = 'ok';
      await removeRemoteGame(makeRepo({ baseUrl }), 'game-1');

      const last = received.at(-1);
      expect(last?.method).toBe('DELETE');
      expect(last?.authorization).toBe('Bearer server-token');
    });

    it('rejects when the server has no token configured', async () => {
      const err = await catchError(
        removeRemoteGame(makeRepo({ baseUrl, authToken: null }), 'game-1'),
      );
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository has no auth token configured');
    });

    it('maps a repo 404 to a not found error', async () => {
      behavior = 'not-found';
      const err = await catchError(removeRemoteGame(makeRepo({ baseUrl }), 'game-1'));
      expect(err).toBeInstanceOf(NotFoundError);
      expect((err as Error).message).toBe('Game not found in repository');
    });

    it('maps a repo 401 to a client-actionable error', async () => {
      behavior = 'unauthorized';
      const err = await catchError(removeRemoteGame(makeRepo({ baseUrl }), 'game-1'));
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe('Repository rejected the auth token');
    });

    it('maps an unreachable repo to a bad gateway error', async () => {
      const err = await catchError(
        removeRemoteGame(
          makeRepo({ baseUrl: `http://127.0.0.1:${deadPort ?? 0}` }),
          'game-1',
        ),
      );
      expect(err).toBeInstanceOf(BadGatewayError);
      expect((err as Error).message).toBe('Repository is unreachable');
    });
  });
});

describe('prepared game export admission ownership', () => {
  for (const fails of [false, true]) {
    it(`retains caller lease after consumer ${fails ? 'failure' : 'success'}`, async () => {
      const lease = acquireTransferLease();
      const releaseOther = acquireTransfer();
      try {
        const result = withPreparedGameExport(makeGame(), async plan => {
          expect(plan.entries.some(entry => entry.name === 'manifest.json')).toBe(true);
          if (fails) throw new Error('consumer failed');
          return 'consumed';
        }, undefined, lease);
        if (fails) await expect(result).rejects.toThrow('consumer failed');
        else expect(await result).toBe('consumed');
        expect(() => assertTransferLease(lease)).not.toThrow();
        expect(() => acquireTransfer()).toThrow('Transfer capacity is busy');
      } finally {
        lease.release();
        releaseOther();
      }
    });

    it(`releases owned admission after consumer ${fails ? 'failure' : 'success'}`, async () => {
      const releaseOther = acquireTransfer();
      let releaseRecovered: (() => void) | undefined;
      try {
        const result = withPreparedGameExport(makeGame(), async () => {
          expect(() => acquireTransfer()).toThrow('Transfer capacity is busy');
          if (fails) throw new Error('consumer failed');
          return 'consumed';
        });
        if (fails) await expect(result).rejects.toThrow('consumer failed');
        else expect(await result).toBe('consumed');
        releaseRecovered = acquireTransfer();
      } finally {
        releaseRecovered?.();
        releaseOther();
      }
    });
  }

  it('rejects a released lease before invoking the consumer', async () => {
    const lease = acquireTransferLease();
    lease.release();
    let consumed = false;
    await expect(withPreparedGameExport(makeGame(), async () => {
      consumed = true;
    }, undefined, lease)).rejects.toThrow('Transfer admission lease is no longer active');
    expect(consumed).toBe(false);
  });
});
}
