import { expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.REPO_REVISIONS_TEST_CHILD !== '1') {
  it('runs revision proxy contracts in an isolated API', async () => {
    const root = await mkdtemp(join(tmpdir(), 'repo-revisions-test-'));
    try {
      await mkdir(join(root, 'src', 'db'), { recursive: true });
      await symlink(fileURLToPath(new URL('../src/db/migrations', import.meta.url)), join(root, 'src', 'db', 'migrations'), 'dir');
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        env: { ...process.env, REPO_REVISIONS_TEST_CHILD: '1', LAN_NEXUS_ROOT: root,
          DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', REPO_SSRF_DENY_PRIVATE: 'false' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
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
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 40_000);
} else {
  it('enforces access, forwarding, validation, limits, and credential handling', async () => {
    const { createApp } = await import('../src/app');
    const { db } = await import('../src/db/client');
    const { repos, users } = await import('../src/db/schema');
    const { createSession } = await import('../src/auth/session');
    const generation = 'fc21e7bb-0830-4b9b-8d16-0ce448a39acd';
    const secret = 'private-repository-token';
    const requests: Array<{ path: string; method: string; auth: string | null; body: string }> = [];
    let remoteResponse: (request: Request) => Response = () => new Response(null, { status: 404 });
    const remote = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        requests.push({ path: url.pathname + url.search, method: request.method,
          auth: request.headers.get('authorization'), body: await request.text() });
        return remoteResponse(request);
      },
    });
    let redirected = 0;
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() { redirected++; return Response.json({}); } });
    const server = createApp().listen(0, '127.0.0.1');
    try {
      if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
      const origin = `http://127.0.0.1:${address.port}/api/v1/repos`;
      const repo = db.insert(repos).values({ name: 'Source', baseUrl: remote.url.origin, authToken: secret }).returning().get()!;
      const noTokenRepo = db.insert(repos).values({ name: 'No token', baseUrl: `${remote.url.origin}/no-token` }).returning().get()!;
      async function cookieFor(role: 'admin' | 'moderator' | 'user') {
        const user = db.insert(users).values({ email: `${role}@example.test`, role }).returning().get()!;
        return `session=${(await createSession(user.id)).token}`;
      }
      const admin = await cookieFor('admin');
      const moderator = await cookieFor('moderator');
      const user = await cookieFor('user');
      const api = (path: string, cookie?: string, body?: unknown) => fetch(`${origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'manual',
      });

      for (const kind of ['games', 'servers'] as const) {
        const itemId = kind === 'games' ? 'game_1' : '42';
        const root = `/${repo.id}/${kind}/${itemId}/versions`;
        const version = `${root}/${generation}/2`;
        const upstream = `/${kind}/${itemId}/versions`;
        const prior = requests.length;
        for (const path of [root, `${version}/manifest`, `${version}/promote`]) {
          const body = path.endsWith('/promote') ? { expectedLatestRevision: 3 } : undefined;
          expect((await api(path, undefined, body)).status).toBe(401);
          expect((await api(path, user, body)).status).toBe(403);
          expect((await api(path, moderator, body)).status).toBe(403);
        }
        expect(requests.length).toBe(prior);

        const item = { generation, revision: 2, sha256: 'a'.repeat(64), size: 12, createdAt: '2026-01-01T00:00:00.000Z' };
        remoteResponse = () => Response.json({ items: [item], nextBefore: null });
        const list = await api(`${root}?before=3`, admin);
        expect(list.status).toBe(200);
        expect(list.headers.get('cache-control')).toBe('private, no-store');
        expect(await list.json()).toEqual({ items: [item], nextBefore: null });
        expect(requests.at(-1)).toEqual({ path: `${upstream}?before=3`, method: 'GET', auth: null, body: '' });

        const manifest = { id: kind === 'servers' ? 42 : itemId, name: 'Snapshot', extra: { preserved: true } };
        remoteResponse = () => Response.json(manifest);
        const read = await api(`${version}/manifest`, admin);
        expect(read.status).toBe(200);
        expect(await read.json()).toEqual(manifest);
        expect(requests.at(-1)).toEqual({ path: `${upstream}/${generation}/2/manifest`, method: 'GET', auth: null, body: '' });

        remoteResponse = () => Response.json({ id: itemId, name: secret, token: secret }, { status: 201 });
        const promoted = await api(`${version}/promote`, admin, { expectedLatestRevision: 3 });
        expect(promoted.status).toBe(201);
        expect(await promoted.json()).toEqual({ id: itemId });
        expect(requests.at(-1)).toEqual({ path: `${upstream}/${generation}/2/promote`, method: 'POST',
          auth: `Bearer ${secret}`, body: JSON.stringify({ expectedLatestRevision: 3 }) });

        for (const [status, expected] of [[409, 409], [404, 404], [401, 400], [500, 502]] as const) {
          remoteResponse = () => new Response(secret, { status });
          const response = await api(`${version}/promote`, admin, { expectedLatestRevision: 3 });
          expect(response.status).toBe(expected);
          expect(await response.text()).not.toContain(secret);
        }
        remoteResponse = () => new Response(secret, { status: 404 });
        expect((await api(root, admin)).status).toBe(404);
        expect((await api(`${version}/manifest`, admin)).status).toBe(404);

        for (const path of [root, `${version}/manifest`, `${version}/promote`]) {
          const body = path.endsWith('/promote') ? { expectedLatestRevision: 3 } : undefined;
          for (const responseFactory of [
            () => Response.json({ id: itemId, padding: 'x'.repeat(1_000_000) }),
            () => new Response(new ReadableStream<Uint8Array>({
              start(controller) { controller.enqueue(new Uint8Array(1_000_001)); controller.close(); },
            })),
            () => new Response('{invalid'),
          ]) {
            remoteResponse = responseFactory;
            const response = await api(path, admin, body);
            expect(response.status).toBe(502);
            expect(await response.text()).not.toContain(secret);
          }
        }
        remoteResponse = () => Response.json({ items: Array(101).fill(item), nextBefore: null });
        expect((await api(root, admin)).status).toBe(502);
        remoteResponse = () => Response.json({ id: 'wrong' });
        expect((await api(`${version}/manifest`, admin)).status).toBe(502);
        remoteResponse = () => Response.json({ id: 'wrong' }, { status: 201 });
        expect((await api(`${version}/promote`, admin, { expectedLatestRevision: 3 })).status).toBe(502);

        const beforeInvalid = requests.length;
        for (const path of [`/9007199254740992/${kind}/${itemId}/versions`, `/${repo.id}/${kind}/bad%2Fid/versions`, `${root}?before=0`, `${root}?before=01`,
          `${root}?before=9007199254740992`, `${root}?extra=1`, `${root}/bad/2/manifest`,
          `${root}/${generation}/0/manifest`, `${root}/${generation}/9007199254740992/manifest`, `${version}/manifest?x=1`]) {
          expect((await api(path, admin)).status).toBe(400);
        }
        for (const body of [{}, { expectedLatestRevision: '3' }, { expectedLatestRevision: 0 },
          { expectedLatestRevision: 9007199254740992 }, { expectedLatestRevision: 3, extra: true }]) {
          expect((await api(`${version}/promote`, admin, body)).status).toBe(400);
        }
        expect((await api(`/${noTokenRepo.id}/${kind}/${itemId}/versions/${generation}/2/promote`, admin, { expectedLatestRevision: 3 })).status).toBe(400);
        expect((await api(`/999999/${kind}/${itemId}/versions`, admin)).status).toBe(404);
        expect(requests.length).toBe(beforeInvalid);

        remoteResponse = () => Response.json({ id: itemId });
        expect((await api(`${version}/promote`, admin, { expectedLatestRevision: 3 })).status).toBe(502);
        remoteResponse = () => new Response(null, { status: 307, headers: { location: `${other.url.origin}/stolen` } });
        const redirect = await api(`${version}/promote`, admin, { expectedLatestRevision: 3 });
        expect(redirect.status).toBe(400);
        expect(await redirect.text()).not.toContain(secret);
        expect(redirected).toBe(0);
      }
    } finally {
      remote.stop(true);
      other.stop(true);
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 25_000);
}