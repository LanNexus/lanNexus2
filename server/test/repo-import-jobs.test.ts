import { expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import AdmZip from 'adm-zip';
import type { RepoImportJob } from '../src/modules/repos/import-jobs.service';
import type { WSEvent } from '../src/ws/events';

if (process.env.REPO_IMPORT_JOBS_TEST_CHILD !== '1') {
  it('runs repository import jobs against isolated HTTP and WebSocket servers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'repo-import-jobs-test-'));
    try {
      await mkdir(join(root, 'src', 'db'), { recursive: true });
      await symlink(fileURLToPath(new URL('../src/db/migrations', import.meta.url)), join(root, 'src', 'db', 'migrations'), 'dir');
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        env: {
          ...process.env,
          REPO_IMPORT_JOBS_TEST_CHILD: '1',
          LAN_NEXUS_ROOT: root,
          DATABASE_PATH: ':memory:',
          NODE_ENV: 'test',
          LOG_LEVEL: 'error',
          REPO_SSRF_DENY_PRIVATE: 'false',
        },
        stdout: 'pipe', stderr: 'pipe',
      });
      const timer = setTimeout(() => child.kill(), 12_000);
      try {
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
        ]);
        expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
      } finally {
        clearTimeout(timer);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);
} else {
  it('streams progress, recovers it from a snapshot, and completes game and server imports', async () => {
    const { createApp } = await import('../src/app');
    const { db } = await import('../src/db/client');
    const { repos, users, games, servers } = await import('../src/db/schema');
    const { createSession } = await import('../src/auth/session');
    const { initWebSocketServer } = await import('../src/ws');

    const game = { id: 'remote-game', name: 'Game from repository', type: 'archive' };
    const dedicatedServer = { id: 7, name: 'Server from repository', game_name: game.name };
    function zipFile(filename: string, manifest: object) {
      const zip = new AdmZip();
      zip.addFile(filename, Buffer.from(JSON.stringify(manifest)));
      zip.addFile('padding.bin', Buffer.from(crypto.getRandomValues(new Uint8Array(65_536))));
      return Uint8Array.from(zip.toBuffer());
    }
    const gameZip = zipFile('manifest.json', game);
    const serverZip = zipFile('game-server.json', dedicatedServer);
    const generation = 'c0c6d9ab-737b-420e-b7f2-4aeb9ce77b34';
    const revision = (zip: Uint8Array) => ({ generation, revision: 1, sha256: createHash('sha256').update(zip).digest('hex'), size: zip.length, createdAt: '2026-12-06T00:00:00.000Z' });
    const chunkSize = 16_384;
    let gameDownload: ReadableStreamDefaultController<Uint8Array> | undefined;
    let gameRequests = 0;
    const remote = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      fetch(req) {
        switch (new URL(req.url).pathname) {
          case '/games/remote-game/versions': return Response.json({ items: [new URL(req.url).search ? revision(gameZip) : { ...revision(gameZip), revision: 2 }], nextBefore: null });
          case `/games/remote-game/versions/${generation}/1/manifest`: return Response.json(game);
          case `/games/remote-game/versions/${generation}/1/download`:
            gameRequests++;
            return new Response(new ReadableStream<Uint8Array>({
              start(controller) {
                gameDownload = controller;
                controller.enqueue(gameZip.subarray(0, chunkSize));
              },
            }));
          case '/servers/7/versions': return Response.json({ items: [new URL(req.url).search ? revision(serverZip) : { ...revision(serverZip), revision: 2 }], nextBefore: null });
          case `/servers/7/versions/${generation}/1/manifest`: return Response.json(dedicatedServer);
          case `/servers/7/versions/${generation}/1/download`:
            return new Response(new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(serverZip);
                controller.close();
              },
            }), { headers: { 'X-Archive-Size': String(serverZip.length) } });
          default: return new Response(null, { status: 404 });
        }
      },
    });
    const server = createApp().listen(0, '127.0.0.1');
    const wss = initWebSocketServer(server);
    const clients: WebSocket[] = [];
    try {
      if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
      const origin = `http://127.0.0.1:${address.port}`;
      const repo = db.insert(repos).values({ name: 'Source', baseUrl: remote.url.origin }).returning().get()!;
      async function cookieFor(role: 'admin' | 'user') {
        const user = db.insert(users).values({ email: `${role}@example.test`, role }).returning().get()!;
        return `session=${(await createSession(user.id)).token}`;
      }
      const admin = await cookieFor('admin');
      const user = await cookieFor('user');
      const api = (endpoint: string, method = 'GET', cookie = admin, body?: object) =>
        fetch(`${origin}/api/v1/repos${endpoint}`, {
          method,
          headers: { Cookie: cookie, ...(body && { 'Content-Type': 'application/json' }) },
          body: body && JSON.stringify(body),
        });
      async function waitFor<T>(find: () => T | undefined): Promise<T> {
        const deadline = Date.now() + 3000;
        let result = find();
        while (result === undefined && Date.now() < deadline) {
          await Bun.sleep(10);
          result = find();
        }
        if (result === undefined) throw new Error('Expected WebSocket event was not received');
        return result;
      }
      async function connect(cookie: string) {
        const events: WSEvent[] = [];
        const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { headers: { Cookie: cookie } });
        clients.push(socket);
        socket.addEventListener('message', event => events.push(JSON.parse(event.data)));
        await waitFor(() => events.find(event => event.type === 'connection:ready'));
        return { socket, events };
      }
      const first = await connect(admin);
      const regularUser = await connect(user);
      const gamePath = `/${repo.id}/games/${game.id}/import-jobs`;
      expect((await api(gamePath, 'POST', user)).status).toBe(403);
      expect((await api('/import-jobs', 'GET', user)).status).toBe(403);

      const { createdAt: _gameCreatedAt, ...gameSelection } = revision(gameZip);
      const accepted = await api(gamePath, 'POST', admin, { listedBytes: gameZip.length, selectedRevision: gameSelection });
      expect(accepted.status).toBe(202);
      const { job, instanceId } = await accepted.json();
      expect(job).toMatchObject({ status: 'running', phase: 'preparing', selectedRevision: gameSelection });
      const duplicate = await api(gamePath, 'POST', admin, { selectedRevision: gameSelection });
      expect((await duplicate.json()).job.id).toBe(job.id);
      expect((await api(gamePath, 'POST')).status).toBe(409);
      expect((await api(gamePath, 'POST', admin, { selectedRevision: { ...gameSelection, revision: 2 } })).status).toBe(409);
      await waitFor(() => first.events.find(event => event.type === 'repo:import:updated' &&
        event.payload.job.id === job.id && event.payload.job.download !== null));

      // Wait for the progress interval before supplying more bytes.
      await Bun.sleep(1050);
      gameDownload!.enqueue(gameZip.subarray(chunkSize, 2 * chunkSize));
      const update = await waitFor(() => first.events.find(event => event.type === 'repo:import:updated' &&
        event.payload.job.id === job.id && (event.payload.job.download?.receivedBytes ?? 0) > chunkSize));
      expect(update.payload.job.download).toMatchObject({
        totalBytes: gameZip.length, estimatedSeconds: expect.any(Number),
      });
      first.socket.close();
      const snapshot: { instanceId: string; items: RepoImportJob[] } = await (await api('/import-jobs')).json();
      expect(snapshot.instanceId).toBe(instanceId);
      expect(snapshot.items[0]).toMatchObject({
        id: job.id, status: 'running', phase: 'downloading',
        download: update.payload.job.download,
      });

      const returning = await connect(admin);
      gameDownload!.enqueue(gameZip.subarray(2 * chunkSize));
      gameDownload!.close();
      const gameDone = await waitFor(() => returning.events.find(event => event.type === 'repo:import:updated' &&
        event.payload.job.id === job.id && event.payload.job.status === 'succeeded'));
      expect(gameDone.payload.job.localId).toEqual(expect.any(String));
      expect(gameRequests).toBe(1);
      expect(db.select().from(games).all()[0]).toMatchObject({ sourceRepoGeneration: generation, sourceRevision: 1, sourceRevisionDigest: revision(gameZip).sha256 });

      const { createdAt: _serverCreatedAt, ...serverSelection } = revision(serverZip);
      const serverAccepted = await api(`/${repo.id}/servers/${dedicatedServer.id}/import-jobs`,
        'POST', admin, { listedBytes: serverZip.length + 1, selectedRevision: serverSelection });
      expect(serverAccepted.status).toBe(202);
      const serverJob = (await serverAccepted.json()).job;
      const serverDone = await waitFor(() => returning.events.find(event => event.type === 'repo:import:updated' &&
        event.payload.job.id === serverJob.id && event.payload.job.status !== 'running'));
      expect(serverDone.payload.job).toMatchObject({
        kind: 'server', status: 'succeeded', phase: 'extracting', localId: expect.any(String),
      });
      expect(db.select().from(servers).all()[0]).toMatchObject({ sourceRepoGeneration: generation, sourceRevision: 1, sourceRevisionDigest: revision(serverZip).sha256 });
      expect(returning.events.some(event => event.type === 'repo:import:updated' &&
        event.payload.job.id === serverJob.id && event.payload.job.download?.totalBytes === serverZip.length)).toBe(true);
      for (const [kind, remoteId, selectedRevision] of [['games', game.id, gameSelection], ['servers', String(dedicatedServer.id), serverSelection]] as const) {
        const stale = await api(`/${repo.id}/${kind}/${remoteId}/import-jobs`, 'POST', admin, {
          selectedRevision: { ...selectedRevision, generation: '0d1b14b9-e06a-430e-8e80-c2a48f088eaa' },
        });
        const staleJob = (await stale.json()).job;
        const failed = await waitFor(() => returning.events.find(event => event.type === 'repo:import:updated' &&
          event.payload.job.id === staleJob.id && event.payload.job.status === 'failed'));
        expect(failed.payload.job.error).toContain('generation');
        const forged = await api(`/${repo.id}/${kind}/${remoteId}/import-jobs`, 'POST', admin, {
          selectedRevision: { ...selectedRevision, sha256: 'b'.repeat(64) },
        });
        const forgedJob = (await forged.json()).job;
        const rejected = await waitFor(() => returning.events.find(event => event.type === 'repo:import:updated' &&
          event.payload.job.id === forgedJob.id && event.payload.job.status === 'failed'));
        expect(rejected.payload.job.error).toContain('does not match');
      }
      const missing = await api(`/${repo.id}/games/missing/import-jobs`, 'POST');
      const missingJob = (await missing.json()).job;
      const failure = await waitFor(() => returning.events.find(event => event.type === 'repo:import:updated' &&
        event.payload.job.id === missingJob.id && event.payload.job.status === 'failed'));
      expect(failure.payload.job.error).toBe('Game not found in repository');
      expect(regularUser.events.some(event => event.type === 'repo:import:updated')).toBe(false);
    } finally {
      for (const client of clients) client.close();
      remote.stop(true);
      await new Promise<void>(resolve => wss.close(() => resolve()));
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 8000);
}
