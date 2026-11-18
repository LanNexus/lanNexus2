import { afterAll, expect, it } from 'bun:test';

// Keep the real database and HTTP stack isolated from other suites' module mocks.
if (process.env.GAME_PLATFORM_TEST_CHILD !== '1') {
  it('persists game platforms through HTTP, resources, exports, and repo mapping', async () => {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      cwd: new URL('..', import.meta.url).pathname,
      env: { ...process.env, GAME_PLATFORM_TEST_CHILD: '1', DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
  }, 30_000);
} else {
  const { createApp } = await import('../src/app');
  const { db } = await import('../src/db/client');
  const { games, users } = await import('../src/db/schema');
  const { createSession } = await import('../src/auth/session');
  const { GameResource } = await import('../src/modules/games/games.resource');
  const { repoManifestSchema, buildGameInsert } = await import('../src/modules/repos/importer/manifest-map');
  const { eq } = await import('drizzle-orm');
  const { default: AdmZip } = await import('adm-zip');
  const server = createApp().listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP test port');
  const origin = `http://127.0.0.1:${address.port}/api/v1/games`;
  const admin = db.insert(users).values({ email: 'platform@example.test', role: 'admin' }).returning().get()!;
  const headers = { Cookie: `session=${(await createSession(admin.id)).token}`, 'Content-Type': 'application/json' };
  const request = (url: string, method = 'GET', body?: object) => fetch(url, {
    method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('defaults database and API creates to archive without inferring Steam from an app ID', async () => {
    const row = db.insert(games).values({ id: crypto.randomUUID(), name: 'Legacy insert', type: 'custom', steamAppId: '730' }).returning().get()!;
    expect(row.platform).toBe('archive');
    expect(GameResource.make(row)).toMatchObject({ platform: 'archive', type: 'custom' });
    const response = await request(origin, 'POST', { name: 'Legacy client', type: 'custom', steamAppId: '730' });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ platform: 'archive', type: 'custom', steamAppId: '730' });
  });

  it.each(['steam', 'archive'])('preserves %s through unrelated PATCH, list/detail, export, and import mapping', async (platform) => {
    const created = await request(origin, 'POST', { name: 'Platform game', type: 'archive', platform });
    expect(created.status).toBe(201);
    const game = await created.json();
    expect(game).toMatchObject({ platform, type: 'archive' });
    const patched = await request(`${origin}/${game.id}`, 'PATCH', { name: 'Renamed platform game' });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({ platform, type: 'archive' });
    expect(db.select().from(games).where(eq(games.id, game.id)).get()?.platform).toBe(platform);
    expect(await (await request(`${origin}/${game.id}`)).json()).toMatchObject({ platform });
    const list = await (await request(origin)).json();
    expect(list.items.find((item: { id: string }) => item.id === game.id)).toMatchObject({ platform });
    const exported = await request(`${origin}/${game.id}/export`);
    expect(exported.status).toBe(200);
    const zip = new AdmZip(Buffer.from(await exported.arrayBuffer()));
    const manifest = JSON.parse(zip.readAsText('manifest.json'));
    expect(manifest).toMatchObject({ platform, type: 'archive' });
    const insert = buildGameInsert(repoManifestSchema.parse(manifest), { images: new Map(), archives: new Map() }, {
      repoId: 1, newId: crypto.randomUUID(),
    });
    const copy = db.insert(games).values(insert).returning().get()!;
    expect(GameResource.make(copy)).toMatchObject({ platform, type: 'archive' });
    const switched = await request(`${origin}/${game.id}`, 'PATCH', { platform: platform === 'steam' ? 'archive' : 'steam' });
    expect(switched.status).toBe(200);
    expect(await switched.json()).toMatchObject({ platform: platform === 'steam' ? 'archive' : 'steam', type: 'archive' });
  });

  it('rejects invalid platforms on create and PATCH without changing the saved value', async () => {
    const created = await request(origin, 'POST', { name: 'Steam game', type: 'custom', platform: 'steam' });
    expect(created.status).toBe(201);
    const game = await created.json();
    for (const platform of ['Steam', 'ARCHIVE', 'custom', '', null]) {
      expect((await request(origin, 'POST', { name: 'Invalid', type: 'FPS', platform })).status).toBe(400);
      expect((await request(`${origin}/${game.id}`, 'PATCH', { platform })).status).toBe(400);
    }
    expect(await (await request(`${origin}/${game.id}`)).json()).toMatchObject({ platform: 'steam' });
  });
}
