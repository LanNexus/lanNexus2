import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { Game, Repo } from '../../db/schema';
import { BadRequestError, BadGatewayError, NotFoundError } from '../../shared/errors';
import { removeRemoteGame, uploadLocalGameToRepo } from './proxy.service';

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: '95426a01-2fae-42ae-b76a-98c40f81fa67',
    steamGridDbId: null,
    steamAppId: null,
    rawgId: null,
    igdbId: null,
    sourceRepoId: null,
    sourceGameId: null,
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
    body: string;
  }>;
  let behavior: 'ok' | 'unauthorized' | 'not-found' | 'error' | 'invalid';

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
            id: 'game-1',
            name: 'Test Game',
            icon: `${baseUrl}/games/game-1/images/icon.png`,
            downloadUrl: `${baseUrl}/games/game-1/download`,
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

      expect(result.id).toBe('game-1');
      expect(result.icon).toBe('/api/v1/repos/1/games/game-1/images/icon.png');

      const last = received.at(-1);
      expect(last?.method).toBe('POST');
      expect(last?.authorization).toBe('Bearer server-token');
      expect(last?.contentType).toContain('multipart/form-data');
      expect(last?.body).toContain('manifest.json');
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
