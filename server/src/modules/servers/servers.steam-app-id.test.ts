import { expect, mock, test } from 'bun:test';
import { eq } from 'drizzle-orm';

test('dedicated Steam app ID persists through API requests and server broadcasts', async () => {
  if (!process.env.SERVER_STEAM_ID_TEST_CHILD) {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      cwd: `${import.meta.dir}/../../..`,
      env: {
        ...process.env,
        SERVER_STEAM_ID_TEST_CHILD: '1',
        DATABASE_PATH: ':memory:',
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
        UDP_DISCOVERY_ENABLED: 'false',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    return;
  }

  const events: Array<{ type: string; payload: { steamAppId: string | null } }> = [];
  mock.module('../../ws', () => ({
    broadcast: (event: typeof events[number]) => events.push(event),
    initWebSocketServer: () => {},
  }));
  const { db } = await import('../../db/client');
  const { games, servers, users } = await import('../../db/schema');
  const { createSession } = await import('../../auth/session');
  const { createApp } = await import('../../app');
  const game = db.insert(games).values({ id: crypto.randomUUID(), name: 'Steam game', type: 'Game', steamAppId: '111' }).returning().get();
  const user = db.insert(users).values({ email: 'steam-test@example.test', role: 'admin' }).returning().get();
  const cookie = `session=${(await createSession(user.id)).token}`;
  const listener = createApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => listener.once('listening', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener address');
  const base = `http://127.0.0.1:${address.port}/api/v1/servers`;
  async function request(url: string, method: string, body?: unknown) {
    const response = await fetch(url, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }
  try {
    const created = await request(base, 'POST', { gameId: game.id, steamAppId: '1234567890' });
    expect(created.status).toBe(201);
    expect(created.body.steamAppId).toBe('1234567890');
    const id = created.body.id as number;
    expect(events.find((event) => event.type === 'server:created')?.payload.steamAppId).toBe('1234567890');
    expect(db.select().from(servers).where(eq(servers.id, id)).get()!.steamAppId).toBe('1234567890');
    expect((await request(`${base}/${id}`, 'GET')).body.steamAppId).toBe('1234567890');
    expect((await request(`${base}/${id}`, 'PATCH', { name: 'Renamed' })).body.steamAppId).toBe('1234567890');
    expect((await request(`${base}/${id}`, 'PATCH', { steamAppId: '01' })).status).toBe(400);
    expect((await request(`${base}/${id}`, 'PATCH', { steamAppId: null })).body.steamAppId).toBeNull();
    expect(events.filter((event) => event.type === 'server:updated').at(-1)?.payload.steamAppId).toBeNull();
    expect(db.select().from(servers).where(eq(servers.id, id)).get()!.steamAppId).toBeNull();
    const omitted = await request(base, 'POST', { gameId: game.id });
    expect(omitted.status).toBe(201);
    expect(omitted.body.steamAppId).toBeNull();
    expect(db.select().from(games).where(eq(games.id, game.id)).get()!.steamAppId).toBe('111');
  } finally {
    await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  }
}, 30_000);