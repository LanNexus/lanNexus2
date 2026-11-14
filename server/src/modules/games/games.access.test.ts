import { afterAll, beforeAll, expect, it } from 'bun:test';
import { z } from 'zod';

// Isolate the real database and WebSocket modules from other tests' module mocks.
if (process.env.GAME_ACCESS_TEST_CHILD !== '1') {
  it('enforces game publication across HTTP and live desktop updates', async () => {
    const subprocess = Bun.spawn([process.execPath, 'test', import.meta.path], {
      cwd: import.meta.dir,
      env: {
        ...process.env,
        GAME_ACCESS_TEST_CHILD: '1',
        DATABASE_PATH: ':memory:',
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
        DISCORD_CLIENT_ID: '',
        DISCORD_CLIENT_SECRET: '',
        DISCORD_REDIRECT_URI: '',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
  }, 30_000);
} else {
  const { createApp } = await import('@/app');
  const { db } = await import('@/db/client');
  const { games, users, gameKeys, servers } = await import('@/db/schema');
  const { createSession } = await import('@/auth/session');
  const { initWebSocketServer, broadcast } = await import('@/ws');
  const { GameResource } = await import('@/modules/games/games.resource');
  const { ARCHIVE_UPLOAD_DIR, imageUrlToPath, serverArchiveUrlToPath } = await import('@/middleware/upload');
  const { unlink } = await import('node:fs/promises');
  const { default: path } = await import('node:path');
  const { default: WebSocket } = await import('ws');
  const { eq } = await import('drizzle-orm');
  type GameEvent = { type: string; payload: { id?: string; status?: string } };
  const server = createApp().listen(0, '127.0.0.1');
  const wss = initWebSocketServer(server);
  const archiveName = `${crypto.randomUUID()}.zip`;
  const archivePath = path.join(ARCHIVE_UPLOAD_DIR, archiveName);
  const archiveUrl = `/uploads/games/archives/${archiveName}`;
  const listSchema = z.object({
    items: z.array(z.object({ id: z.string() })),
    meta: z.object({ page: z.number(), perPage: z.number(), total: z.number(), totalPages: z.number() }),
  });
  let origin: string;
  let adminCookie: Record<string, string>;
  let playerCookie: Record<string, string>;
  let desktop: Record<string, string>;
  let desktopAdmin: Record<string, string>;
  const extraFiles: string[] = [];

  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      if (server.listening) return resolve();
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
    origin = `http://127.0.0.1:${address.port}`;
    const admin = db.insert(users).values({ email: 'admin@example.test', role: 'admin' }).returning().get()!;
    const player = db.insert(users).values({ displayName: 'Player', role: 'user' }).returning().get()!;
    adminCookie = { Cookie: `session=${(await createSession(admin.id)).token}` };
    playerCookie = { Cookie: `session=${(await createSession(player.id)).token}` };
    desktop = { Authorization: `Bearer ${(await createSession(player.id, 'desktop-basic')).token}` };
    desktopAdmin = { Authorization: `Bearer ${(await createSession(admin.id, 'desktop-discord')).token}` };
    db.insert(games).values([
      { id: 'draft', name: 'Draft game', type: 'fps', status: 'Draft', archive: archiveUrl },
      { id: 'published', name: 'Published game', type: 'fps', status: 'Published' },
      { id: 'other', name: 'Other status', type: 'fps', status: 'Archived' },
    ]).run();
    db.insert(gameKeys).values({ gameId: 'draft', key: 'draft-key' }).run();
    await Bun.write(archivePath, 'test archive contents');
  });

  afterAll(async () => {
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    server.closeAllConnections();
    if (server.listening) {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
    await unlink(archivePath);
    for (const file of extraFiles) await unlink(file).catch(() => {});
  });

  it('filters lists and pagination, even with an explicit draft filter or admin desktop session', async () => {
    for (const [viewer, headers] of Object.entries({ anonymous: {}, playerCookie, desktop, desktopAdmin })) {
      const response = await fetch(`${origin}/api/v1/games?perPage=1`, { headers });
      const body = await response.json();
      expect({ viewer, status: response.status, error: response.ok ? undefined : body })
        .toEqual({ viewer, status: 200, error: undefined });
      const result = listSchema.parse(body);
      expect(result.items.map((game) => game.id)).toEqual(['published']);
      expect(result.meta).toEqual({ page: 1, perPage: 1, total: 1, totalPages: 1 });
      const filtered = await fetch(`${origin}/api/v1/games?status=Draft`, { headers });
      expect(listSchema.parse(await filtered.json()).meta.total).toBe(0);
    }
    const admin = await fetch(`${origin}/api/v1/games?status=Draft`, { headers: adminCookie });
    expect(listSchema.parse(await admin.json()).items.map((game) => game.id)).toEqual(['draft']);
    const invalid = await fetch(`${origin}/api/v1/games`, { headers: { Authorization: 'Bearer invalid' } });
    expect(invalid.status).toBe(401);
  });

  it('blocks draft details, queries, keys, play sessions, and game server starts', async () => {
    for (const headers of [playerCookie, desktop, desktopAdmin]) {
      for (const [url, method] of [
        ['/api/v1/games/draft', 'GET'],
        ['/api/v1/games/draft/status?host=127.0.0.1', 'GET'],
        ['/api/v1/games/draft/keys', 'GET'],
        ['/api/v1/games/draft/keys/claim', 'POST'],
        ['/api/v1/games/draft/sessions', 'GET'],
        ['/api/v1/games/draft/sessions', 'POST'],
        ['/api/v1/games/draft/get-or-start', 'POST'],
      ]) {
        const response = await fetch(`${origin}${url}`, { method, headers });
        expect({ url, status: response.status }).toEqual({ url, status: 404 });
        expect(await response.json()).toMatchObject({ message: 'Game not found', code: 'NOT_FOUND' });
      }
    }
    expect((await fetch(`${origin}/api/v1/games/draft`)).status).toBe(404);
    expect((await fetch(`${origin}/api/v1/games/draft`, { headers: adminCookie })).status).toBe(200);
    expect((await fetch(`${origin}/api/v1/games/draft/export`, { headers: desktopAdmin })).status).toBe(404);
    expect((await fetch(`${origin}/api/v1/games/published`, { headers: desktop })).status).toBe(200);
    expect((await fetch(`${origin}/api/v1/games/published/sessions`, { method: 'POST', headers: desktop })).status).toBe(201);
  });

  it('serves draft archives publicly, including alternate static paths and range requests', async () => {
    for (const headers of [{}, desktop, desktopAdmin]) {
      for (const url of [archiveUrl, `/uploads//games/archives/${archiveName}`, `/uploads/%67ames/archives/${archiveName}`]) {
        const response = await fetch(`${origin}${url}`, { headers: { ...headers, Range: 'bytes=0-3' } });
        expect({ url, status: response.status }).toEqual({ url, status: 206 });
        expect(await response.text()).toBe('test');
      }
    }
    const admin = await fetch(`${origin}${archiveUrl}`, { headers: adminCookie });
    expect(admin.status).toBe(200);
    expect(await admin.text()).toBe('test archive contents');
    db.update(games).set({ status: 'Published' }).where(eq(games.id, 'draft')).run();
    try {
      expect((await fetch(`${origin}${archiveUrl}`, { headers: desktop })).status).toBe(200);
    } finally {
      db.update(games).set({ status: 'Draft' }).where(eq(games.id, 'draft')).run();
    }
    const head = await fetch(`${origin}${archiveUrl}`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('clears files only after saving and preserves cross-field and URL-alias references', async () => {
    const filename = `${crypto.randomUUID()}.png`;
    const url = `/uploads/games/${filename}`;
    const file = imageUrlToPath(url)!;
    extraFiles.push(file);
    await Bun.write(file, 'shared artwork');
    const id = crypto.randomUUID();
    const otherId = crypto.randomUUID();
    db.insert(games).values([
      { id, name: 'Cleanup owner', type: 'FPS', icon: url, logo: url },
      { id: otherId, name: 'Alias owner', type: 'FPS', heroImage: `https://example.test/uploads/%67ames/${filename}?v=1` },
    ]).run();
    const patch = (gameId: string, body: object) => fetch(`${origin}/api/v1/games/${gameId}`, {
      method: 'PATCH', headers: { ...adminCookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await patch(id, { name: 'Renamed' })).status).toBe(200);
    expect(db.select().from(games).where(eq(games.id, id)).get()?.icon).toBe(url);
    expect((await patch(id, { icon: null, type: null })).status).toBe(400);
    expect(await Bun.file(file).exists()).toBe(true);
    expect(db.select().from(games).where(eq(games.id, id)).get()?.icon).toBe(url);
    const cleared = await patch(id, { icon: null });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ icon: null, logo: url });
    expect(await Bun.file(file).exists()).toBe(true);
    expect((await patch(id, { logo: null })).status).toBe(200);
    expect(await Bun.file(file).exists()).toBe(true);
    // Remove the alias reference, then supply a canonical cleanup candidate.
    expect((await patch(otherId, { heroImage: url })).status).toBe(200);
    expect((await patch(otherId, { heroImage: null })).status).toBe(200);
    expect(await Bun.file(file).exists()).toBe(false);
    db.delete(games).where(eq(games.id, id)).run();
    db.delete(games).where(eq(games.id, otherId)).run();
  });

  it('retains shared game/server archives until the last owner is deleted', async () => {
    for (const base of ['/uploads/games/archives', '/uploads/servers/archives']) {
      const filename = `${crypto.randomUUID()}.zip`;
      const url = `${base}/${filename}`;
      const file = base.includes('/servers/') ? serverArchiveUrlToPath(url)! : path.join(ARCHIVE_UPLOAD_DIR, filename);
      extraFiles.push(file);
      await Bun.write(file, 'shared archive');
      const owner = crypto.randomUUID();
      const survivor = crypto.randomUUID();
      db.insert(games).values([
        { id: owner, name: 'Archive owner', type: 'FPS', archive: url },
        { id: survivor, name: 'Surviving game', type: 'FPS' },
      ]).run();
      const instance = db.insert(servers).values({ name: 'Shared server', gameId: survivor, archive: url }).returning().get()!;
      expect((await fetch(`${origin}/api/v1/games/${owner}`, { method: 'DELETE', headers: adminCookie })).status).toBe(204);
      expect(db.select().from(games).where(eq(games.id, owner)).get()).toBeUndefined();
      expect(await Bun.file(file).exists()).toBe(true);
      expect((await fetch(`${origin}/api/v1/servers/${instance.id}/archive`, { method: 'DELETE', headers: adminCookie })).status).toBe(200);
      expect(db.select().from(servers).where(eq(servers.id, instance.id)).get()?.archive).toBeNull();
      expect(await Bun.file(file).exists()).toBe(false);
      db.delete(games).where(eq(games.id, survivor)).run();
    }
  });

  it('hides live drafts, removes unpublished games, and restores republished games', async () => {
    const clients = await Promise.all([adminCookie, playerCookie, desktop, desktopAdmin].map(async (headers) => {
      const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { headers });
      const events: GameEvent[] = [];
      await new Promise<void>((resolve, reject) => {
        socket.on('error', reject);
        socket.on('close', () => reject(new Error('WebSocket closed before ready')));
        socket.on('message', (message) => {
          const event: GameEvent = JSON.parse(message.toString());
          if (event.type === 'connection:ready') resolve();
          else events.push(event);
        });
      });
      return { socket, events };
    }));
    try {
      const game = db.select().from(games).where(eq(games.id, 'draft')).get()!;
      broadcast({ type: 'game:created', payload: new GameResource(game).toArray() });
      for (const status of ['Published', 'Draft', 'Published']) {
        const response = await fetch(`${origin}/api/v1/games/draft`, {
          method: 'PATCH',
          headers: { ...adminCookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ status }),
        });
        expect(response.status).toBe(200);
      }
      const delivered = clients.map(({ socket }) => new Promise<void>((resolve) => {
        socket.on('message', (message) => {
          const event: GameEvent = JSON.parse(message.toString());
          if (event.payload.id === 'barrier') resolve();
        });
      }));
      broadcast({ type: 'game:deleted', payload: { id: 'barrier' } });
      await Promise.all(delivered);
      expect(clients[0]!.events.map((event) => event.type)).toEqual([
        'game:created', 'game:updated', 'game:updated', 'game:updated', 'game:deleted',
      ]);
      for (const { events } of clients.slice(1)) {
        expect(events.map((event) => ({ type: event.type, id: event.payload.id, status: event.payload.status }))).toEqual([
          { type: 'game:updated', id: 'draft', status: 'Published' },
          { type: 'game:deleted', id: 'draft', status: undefined },
          { type: 'game:updated', id: 'draft', status: 'Published' },
          { type: 'game:deleted', id: 'barrier', status: undefined },
        ]);
        expect(events[1]!.payload).toEqual({ id: 'draft' });
      }
    } finally {
      for (const { socket } of clients) socket.terminate();
    }
  });
}
