import { expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.REPOSITORY_UPGRADE_TEST_CHILD !== '1') {
  it('checks upgrade status through isolated HTTP routes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'repository-upgrade-'));
    try {
      await mkdir(join(root, 'src/db'), { recursive: true });
      await symlink(fileURLToPath(new URL('../src/db/migrations', import.meta.url)), join(root, 'src/db/migrations'), 'dir');
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        env: { ...process.env, REPOSITORY_UPGRADE_TEST_CHILD: '1', LAN_NEXUS_ROOT: root, DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', REPO_SSRF_DENY_PRIVATE: 'false', REPO_HTTP_TIMEOUT_MS: '1000' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const timer = setTimeout(() => child.kill(), 30000);
      try {
        const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
      } finally { clearTimeout(timer); }
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 35000);
} else {
  it('enforces access and reports repository state without changing local records', async () => {
    const { createApp } = await import('../src/app');
    const { db } = await import('../src/db/client');
    const { repos, users, games, servers, agents } = await import('../src/db/schema');
    const { createSession } = await import('../src/auth/session');
    const { eq } = await import('drizzle-orm');
    const generation = 'c0c6d9ab-737b-420e-b7f2-4aeb9ce77b34';
    const otherGeneration = 'c0c6d9ab-737b-420e-b7f2-4aeb9ce77b35';
    const digest = 'a'.repeat(64);
    const revision = { generation, revision: 3, sha256: digest, size: 12, createdAt: '2026-12-06T00:00:00.000Z' };
    let remoteHandler: (request: Request) => Response = () => Response.json({ items: [revision], nextBefore: null });
    const requests: { path: string; authorization: string | null }[] = [];
    const remote = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
      requests.push({ path: new URL(request.url).pathname, authorization: request.headers.get('authorization') });
      return remoteHandler(request);
    } });
    const http = createApp().listen(0, '127.0.0.1');
    try {
      if (!http.listening) await new Promise<void>(resolve => http.once('listening', resolve));
      const address = http.address();
      if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
      const origin = `http://127.0.0.1:${address.port}`;
      const repo = db.insert(repos).values({ name: 'Source', baseUrl: remote.url.origin, authToken: 'secret-token' }).returning().get()!;
      async function cookie(role: string) {
        const user = db.insert(users).values({ email: `${role}@example.test`, role }).returning().get()!;
        return `session=${(await createSession(user.id)).token}`;
      }
      const admin = await cookie('admin');
      const moderator = await cookie('moderator');
      const user = await cookie('user');
      const game = db.insert(games).values({ id: crypto.randomUUID(), name: 'Game', type: 'Custom', sourceRepoId: repo.id, sourceGameId: 'remote-game', sourceRepoGeneration: generation, sourceRevision: 3, sourceRevisionDigest: digest }).returning().get()!;
      const agent = db.insert(agents).values({ name: 'Assigned agent', os: 'linux', ip: '127.0.0.1' }).returning().get()!;
      const server = db.insert(servers).values({ name: 'Server', gameId: game.id, agentId: agent.id, sourceRepoId: repo.id, sourceServerId: 'remote-server', sourceRepoGeneration: generation, sourceRevision: 3, sourceRevisionDigest: digest }).returning().get()!;
      const originalGame = db.select().from(games).where(eq(games.id, game.id)).get();
      const originalServer = db.select().from(servers).where(eq(servers.id, server.id)).get();
      const upgradeResponse = await fetch(`${origin}/api/v1/servers/${server.id}/repository-upgrade`, {
        method: 'POST',
        headers: { Cookie: admin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ generation, revision: 4, digest, localToken: 'b'.repeat(64) }),
      });
      expect(upgradeResponse.status).toBe(404);
      expect(db.select().from(servers).where(eq(servers.id, server.id)).get()).toEqual(originalServer);
      for (const [kind, localId, remoteId] of [['games', game.id, 'remote-game'], ['servers', String(server.id), 'remote-server']] as const) {
        const path = `/api/v1/${kind}/${localId}/repository-upgrade`;
        const call = (session?: string) => fetch(origin + path, { headers: session ? { Cookie: session } : {} });
        for (const [session, status] of [[undefined, 401], [user, 403], [moderator, 403]] as const) {
          const response = await call(session);
          expect(response.status).toBe(status);
          expect(response.headers.get('cache-control')).toBe('no-store');
        }
        expect(requests).toEqual([]);
        async function check(status: string, latest: { generation: string; revision: number; digest: string } | null) {
          const response = await call(admin);
          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          const text = await response.text();
          expect(text).not.toContain('secret-token');
          const result = JSON.parse(text);
          if (kind === 'games') {
            expect(result.localToken).toMatch(/^[a-f0-9]{64}$/);
            delete result.localToken;
          }
          expect(result).toEqual({ status, current: { generation, revision: 3, digest }, latest });
        }
        const latest = (value: typeof revision) => ({ generation: value.generation, revision: value.revision, digest: value.sha256 });
        const cases = [
          { value: revision, status: 'up_to_date' },
          { value: { ...revision, revision: 4, sha256: 'b'.repeat(64) }, status: 'update_available' },
          { value: { ...revision, generation: otherGeneration }, status: 'recreated' },
          { value: { ...revision, revision: 2 }, status: 'unavailable' },
          { value: { ...revision, sha256: 'b'.repeat(64) }, status: 'unavailable' },
        ];
        for (const entry of cases) {
          remoteHandler = () => Response.json({ items: [entry.value], nextBefore: null });
          await check(entry.status, latest(entry.value));
        }
        for (const response of [new Response('{bad'), Response.json({ items: [] }), Response.json({ items: [{ ...revision, sha256: 'bad' }], nextBefore: null }), new Response(null, { status: 503 })]) {
          remoteHandler = () => response;
          await check('unavailable', null);
        }
        remoteHandler = request => new URL(request.url).pathname.endsWith('/versions') ? new Response(null, { status: 404 }) : Response.json({ id: remoteId });
        await check('unsupported', null);
        remoteHandler = () => new Response(null, { status: 404 });
        await check('missing', null);
        remoteHandler = request => new URL(request.url).pathname.endsWith('/versions') ? new Response(null, { status: 404 }) : Response.json({ id: 'wrong' });
        await check('unavailable', null);
        remoteHandler = request => new URL(request.url).pathname.endsWith('/versions') ? new Response(null, { status: 404 }) : new Response('{bad');
        await check('unavailable', null);
        expect(requests.every(request => request.authorization === null)).toBe(true);
        expect(requests.every(request => request.path === `/${kind}/${remoteId}/versions` || request.path === `/${kind}/${remoteId}/manifest`)).toBe(true);
        requests.length = 0;
      }
      expect(db.select().from(games).where(eq(games.id, game.id)).get()).toEqual(originalGame);
      expect(db.select().from(servers).where(eq(servers.id, server.id)).get()).toEqual(originalServer);
      db.update(games).set({ sourceRevision: null }).where(eq(games.id, game.id)).run();
      for (const [kind, id] of [['games', game.id], ['servers', String(server.id)]] as const) {
        if (kind === 'servers') db.update(servers).set({ sourceRevision: null }).where(eq(servers.id, server.id)).run();
        const response = await fetch(`${origin}/api/v1/${kind}/${id}/repository-upgrade`, { headers: { Cookie: admin } });
        expect((await response.json()).status).toBe('not_tracked');
      }
      expect(requests).toEqual([]);
      db.update(games).set({ sourceRevision: 3 }).where(eq(games.id, game.id)).run();
      db.update(servers).set({ sourceRevision: 3 }).where(eq(servers.id, server.id)).run();
      db.update(games).set({ sourceGameId: '../other' }).where(eq(games.id, game.id)).run();
      db.update(servers).set({ sourceServerId: '../other' }).where(eq(servers.id, server.id)).run();
      for (const [kind, id] of [['games', game.id], ['servers', String(server.id)]] as const) {
        const response = await fetch(`${origin}/api/v1/${kind}/${id}/repository-upgrade`, { headers: { Cookie: admin } });
        expect((await response.json()).status).toBe('unavailable');
      }
      expect(requests).toEqual([]);
      db.update(games).set({ sourceGameId: 'remote-game' }).where(eq(games.id, game.id)).run();
      db.update(servers).set({ sourceServerId: 'remote-server' }).where(eq(servers.id, server.id)).run();
      remote.stop(true);
      for (const [kind, id] of [['games', game.id], ['servers', String(server.id)]] as const) {
        const response = await fetch(`${origin}/api/v1/${kind}/${id}/repository-upgrade`, { headers: { Cookie: admin } });
        expect((await response.json()).status).toBe('unavailable');
      }
      db.delete(repos).where(eq(repos.id, repo.id)).run();
      for (const [kind, id] of [['games', game.id], ['servers', String(server.id)]] as const) {
        const response = await fetch(`${origin}/api/v1/${kind}/${id}/repository-upgrade`, { headers: { Cookie: admin } });
        expect((await response.json()).status).toBe('unavailable');
      }
      for (const path of ['/api/v1/games/no-such-game/repository-upgrade', '/api/v1/servers/999999/repository-upgrade']) {
        const response = await fetch(origin + path, { headers: { Cookie: admin } });
        expect(response.status).toBe(404);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
    } finally {
      remote.stop(true);
      http.closeAllConnections();
      await new Promise<void>(resolve => http.close(() => resolve()));
    }
  }, 25000);
}