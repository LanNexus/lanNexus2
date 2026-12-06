import { expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.REPO_COMPATIBILITY_TEST_CHILD !== '1') {
  it('checks repository compatibility against an isolated API and remote', async () => {
    const root = await mkdtemp(join(tmpdir(), 'repo-compatibility-test-'));
    try {
      await mkdir(join(root, 'src', 'db'), { recursive: true });
      await symlink(fileURLToPath(new URL('../src/db/migrations', import.meta.url)), join(root, 'src', 'db', 'migrations'), 'dir');
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        env: {
          ...process.env,
          REPO_COMPATIBILITY_TEST_CHILD: '1',
          LAN_NEXUS_ROOT: root,
          DATABASE_PATH: ':memory:',
          NODE_ENV: 'test',
          LOG_LEVEL: 'error',
          REPO_SSRF_DENY_PRIVATE: 'false',
        },
        stdout: 'pipe', stderr: 'pipe',
      });
      const timer = setTimeout(() => child.kill(), 20_000);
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
  }, 25_000);
} else {
  it('enforces access, version and remote-manifest contracts for games and servers', async () => {
    const { createApp } = await import('../src/app');
    const { db } = await import('../src/db/client');
    const { repos, users } = await import('../src/db/schema');
    const { createSession } = await import('../src/auth/session');
    const { version: localVersion } = await import('../package.json');
    const [major, minor] = localVersion.split('.').map(Number);
    expect(major).toBeGreaterThan(0);

    let remoteRequests: string[] = [];
    let remoteResponse: (request: Request) => Response = () => new Response(null, { status: 404 });
    const remote = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      fetch(request) {
        remoteRequests.push(new URL(request.url).pathname);
        return remoteResponse(request);
      },
    });
    const server = createApp().listen(0, '127.0.0.1');
    try {
      if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
      const origin = `http://127.0.0.1:${address.port}`;
      const repo = db.insert(repos).values({ name: 'Source', baseUrl: remote.url.origin }).returning().get()!;
      async function cookieFor(role: 'admin' | 'moderator' | 'user') {
        const user = db.insert(users).values({ email: `${role}@example.test`, role }).returning().get()!;
        return `session=${(await createSession(user.id)).token}`;
      }
      const admin = await cookieFor('admin');
      const moderator = await cookieFor('moderator');
      const user = await cookieFor('user');
      const api = (path: string, cookie?: string) => fetch(`${origin}/api/v1/repos${path}`, {
        headers: cookie ? { Cookie: cookie } : {},
      });

      for (const kind of ['games', 'servers'] as const) {
        const itemId = kind === 'games' ? 'game_1' : '42';
        const path = `/${repo.id}/${kind}/${itemId}/compatibility`;
        const expectedRemotePath = `/${kind}/${itemId}/manifest`;
        remoteRequests = [];
        expect((await api(path)).status).toBe(401);
        expect((await api(path, user)).status).toBe(403);
        expect((await api(path, moderator)).status).toBe(403);
        expect(remoteRequests).toEqual([]);

        const versions: Array<{ source?: unknown; status: string; returned: string | null }> = [
          { source: `${major! - 1}.99.99`, status: 'too_old', returned: `${major! - 1}.99.99` },
          { source: `${major}.${minor! + 1}.0`, status: 'newer', returned: `${major}.${minor! + 1}.0` },
          { source: `${major! + 1}.0.0`, status: 'newer', returned: `${major! + 1}.0.0` },
          { source: `${major}.${minor}.999`, status: 'compatible', returned: `${major}.${minor}.999` },
          { source: localVersion, status: 'compatible', returned: localVersion },
          { status: 'unknown', returned: null },
          { source: null, status: 'unknown', returned: null },
          { source: '2.1', status: 'unknown', returned: '2.1' },
          { source: '2.1.0-beta', status: 'unknown', returned: '2.1.0-beta' },
          { source: '999999999999999999999.0.0', status: 'unknown', returned: '999999999999999999999.0.0' },
          { source: 123, status: 'unknown', returned: null },
          { source: 'x'.repeat(101), status: 'unknown', returned: null },
        ];
        for (const version of versions) {
          remoteResponse = () => Response.json({ id: kind === 'servers' ? 42 : itemId, appVersion: version.source });
          const response = await api(path, admin);
          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('private, no-store');
          expect(await response.json()).toEqual({ sourceVersion: version.returned, localVersion, status: version.status });
          expect(remoteRequests.at(-1)).toBe(expectedRemotePath);
        }

        const generation = 'c0c6d9ab-737b-420e-b7f2-4aeb9ce77b34';
        const selected = { generation, revision: 1, sha256: 'a'.repeat(64), size: 123 };
        let currentGeneration = generation;
        let latest = 2;
        remoteResponse = request => {
          const url = new URL(request.url);
          if (url.pathname.endsWith('/versions')) {
            const number = url.searchParams.has('before') ? 1 : latest++;
            return Response.json({ items: [{ ...selected, generation: currentGeneration, revision: number, createdAt: '2026-12-06T00:00:00.000Z' }], nextBefore: null });
          }
          return Response.json({ id: kind === 'servers' ? 42 : itemId,
            appVersion: url.pathname.includes('/versions/') ? `${major! - 1}.0.0` : localVersion });
        };
        const query = new URLSearchParams(Object.entries(selected).map(([key, value]) => [key, String(value)])).toString();
        remoteRequests = [];
        const historical = await api(`${path}?${query}`, admin);
        expect(historical.status).toBe(200);
        expect(await historical.json()).toMatchObject({ status: 'too_old', sourceVersion: `${major! - 1}.0.0` });
        expect(remoteRequests).toEqual([`/${kind}/${itemId}/versions`, `/${kind}/${itemId}/versions`, `/${kind}/${itemId}/versions/${generation}/1/manifest`]);
        currentGeneration = '0d1b14b9-e06a-430e-8e80-c2a48f088eaa';
        remoteRequests = [];
        expect((await api(`${path}?${query}`, admin)).status).toBe(409);
        expect(remoteRequests).toEqual([`/${kind}/${itemId}/versions`]);
        remoteRequests = [];
        expect((await api(`${path}?generation=${generation}`, admin)).status).toBe(400);
        expect(remoteRequests).toEqual([]);

        const manifestPrefix = JSON.stringify({ id: itemId }).slice(0, -1) + ',"padding":"';
        const manifestSuffix = '"}';
        const boundaryManifest = manifestPrefix + 'x'.repeat(1_000_000 - manifestPrefix.length - manifestSuffix.length) + manifestSuffix;
        expect(Buffer.byteLength(boundaryManifest)).toBe(1_000_000);
        remoteResponse = () => new Response(boundaryManifest);
        const boundaryResponse = await api(path, admin);
        expect(boundaryResponse.status).toBe(200);
        expect(boundaryResponse.headers.get('cache-control')).toBe('private, no-store');
        expect(await boundaryResponse.json()).toEqual({ sourceVersion: null, localVersion, status: 'unknown' });

        const failures: Array<{ response: () => Response; status: number; message: string }> = [
          { response: () => new Response(null, { status: 404 }), status: 404, message: 'Item not found in repository' },
          { response: () => new Response('upstream error', { status: 500 }), status: 502, message: 'Repository returned 500 for the manifest' },
          { response: () => new Response('{invalid'), status: 502, message: 'Repository returned an invalid manifest' },
          { response: () => Response.json([]), status: 502, message: 'Repository returned an invalid manifest' },
          { response: () => Response.json({}), status: 502, message: 'Repository returned an invalid manifest' },
          { response: () => Response.json({ id: 'different' }), status: 502, message: 'Repository returned an invalid manifest' },
          { response: () => Response.json({ id: itemId, padding: 'x'.repeat(1_000_000) }), status: 502, message: 'Repository returned an invalid manifest' },
          {
            response: () => new Response(new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(boundaryManifest));
                controller.enqueue(new Uint8Array([32]));
                controller.close();
              },
            })),
            status: 502,
            message: 'Repository returned an invalid manifest',
          },
        ];
        for (const failure of failures) {
          remoteResponse = failure.response;
          const response = await api(path, admin);
          expect(response.status).toBe(failure.status);
          expect(response.headers.get('cache-control')).toBe('private, no-store');
          expect(await response.json()).toMatchObject({ message: failure.message });
          expect(remoteRequests.at(-1)).toBe(expectedRemotePath);
        }

        const beforeUnsafe = remoteRequests.length;
        for (const unsafePath of [
          `/0/${kind}/${itemId}/compatibility`,
          `/not-a-number/${kind}/${itemId}/compatibility`,
          `/${repo.id}/${kind}/bad%2Fid/compatibility`,
          `/${repo.id}/${kind}/bad.id/compatibility`,
          `/${repo.id}/${kind}/${'a'.repeat(65)}/compatibility`,
        ]) {
          expect((await api(unsafePath, admin)).status).toBe(400);
        }
        expect(remoteRequests.length).toBe(beforeUnsafe);
        const missingRepo = await api(`/999999/${kind}/${itemId}/compatibility`, admin);
        expect(missingRepo.status).toBe(404);
        expect(missingRepo.headers.get('cache-control')).toBe('private, no-store');
        expect(remoteRequests.length).toBe(beforeUnsafe);
      }
    } finally {
      remote.stop(true);
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 15_000);
}