import { afterAll, beforeAll, expect, it } from 'bun:test';

if (process.env.GAME_TRACKING_TEST_CHILD !== '1') {
  it('tracks game runs over authenticated WebSockets with durable reconnect identity', async () => {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      cwd: import.meta.dir,
      env: {
        ...process.env, GAME_TRACKING_TEST_CHILD: '1', DATABASE_PATH: ':memory:',
        NODE_ENV: 'test', LOG_LEVEL: 'error', DISCORD_CLIENT_ID: '', DISCORD_CLIENT_SECRET: '',
      },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
  }, 30_000);
} else {
  const { db } = await import('@/db/client');
  const { games, playSessions, users } = await import('@/db/schema');
  const { trackGameRun, expireGameRuns } = await import('./play-sessions.tracking');
  const { PlaySessionResource } = await import('./play-sessions.resource');
  const { getSessionStats } = await import('./play-sessions.controller');
  const { createApp } = await import('@/app');
  const { createSession, invalidateSession } = await import('@/auth/session');
  const { resolveRequestSession } = await import('@/auth/request-session');
  const { initWebSocketServer } = await import('@/ws');
  const { eq } = await import('drizzle-orm');
  const { createServer } = await import('node:http');
  const { default: WebSocket } = await import('ws');
  const player = db.insert(users).values({ displayName: 'Player' }).returning().get()!;
  const other = db.insert(users).values({ displayName: 'Other' }).returning().get()!;
  db.insert(games).values([
    { id: 'published', name: 'Published', type: 'fps', status: 'Published' },
    { id: 'second', name: 'Second', type: 'fps', status: 'Published' },
    { id: 'draft', name: 'Draft', type: 'fps', status: 'Draft' },
  ]).run();
  const viewer = { user: { ...player, role: 'user' as const, avatarOptions: null }, sessionKind: 'desktop-basic' as const };
  const at = (seconds: number) => new Date(1_800_000_000_000 + seconds * 1000);
  const message = (type: 'tracking:start' | 'tracking:heartbeat' | 'tracking:stop', runId: string, gameId = 'published') =>
    ({ type, payload: { runId, gameId } });
  const row = (runId: string) => db.select().from(playSessions).where(eq(playSessions.runId, runId)).get()!;

  it('deduplicates starts and distinguishes separate runs of the same game', () => {
    const runId = crypto.randomUUID();
    const first = trackGameRun(viewer, message('tracking:start', runId), at(0));
    const replay = trackGameRun(viewer, message('tracking:start', runId), at(0));
    expect(replay.payload.sessionId).toBe(first.payload.sessionId);
    const secondRunId = crypto.randomUUID();
    const second = trackGameRun(viewer, message('tracking:start', secondRunId), at(0));
    expect(second.payload.sessionId).not.toBe(first.payload.sessionId);
    trackGameRun(viewer, message('tracking:stop', runId), at(30));
    expect(row(secondRunId).endedAt).toBeNull();
  });

  it('retains the original session across reconnects and counts each interval once', () => {
    const runId = crypto.randomUUID();
    const first = trackGameRun(viewer, message('tracking:start', runId), at(0));
    trackGameRun(viewer, message('tracking:heartbeat', runId), at(30));
    trackGameRun(viewer, message('tracking:heartbeat', runId), at(30));
    const resume = trackGameRun(viewer, message('tracking:start', runId), at(90));
    expect(resume.payload.sessionId).toBe(first.payload.sessionId);
    expect(row(runId).trackedSeconds).toBe(90);
    expect(row(runId).startedAt).toEqual(at(0));
  });

  it('expires at exactly two minutes and resumes the same row without counting the offline gap', () => {
    const runId = crypto.randomUUID();
    const started = trackGameRun(viewer, message('tracking:start', runId), at(0));
    trackGameRun(viewer, message('tracking:heartbeat', runId), at(30));
    expireGameRuns(at(149));
    expect(row(runId).endedAt).toBeNull();
    expireGameRuns(at(150));
    expect(row(runId)).toMatchObject({ endedAt: at(30), endReason: 'timeout', trackedSeconds: 30 });
    const resumed = trackGameRun(viewer, message('tracking:start', runId), at(600));
    expect(resumed.payload.sessionId).toBe(started.payload.sessionId);
    expect(row(runId)).toMatchObject({ endedAt: null, trackedSeconds: 30, lastSeenAt: at(600) });
    trackGameRun(viewer, message('tracking:heartbeat', runId), at(630));
    expect(row(runId).trackedSeconds).toBe(60);
  });

  it('does not count an expired gap even before the cleanup timer runs', () => {
    const runId = crypto.randomUUID();
    trackGameRun(viewer, message('tracking:start', runId), at(0));
    trackGameRun(viewer, message('tracking:heartbeat', runId), at(120));
    expect(row(runId).trackedSeconds).toBe(0);
  });

  it('makes stops terminal and idempotent, including stop-before-start delivery', () => {
    const runId = crypto.randomUUID();
    trackGameRun(viewer, message('tracking:start', runId), at(0));
    trackGameRun(viewer, message('tracking:stop', runId), at(45));
    trackGameRun(viewer, message('tracking:heartbeat', runId), at(60));
    trackGameRun(viewer, message('tracking:stop', runId), at(90));
    expect(row(runId)).toMatchObject({ endedAt: at(45), trackedSeconds: 45, endReason: 'stopped' });
    const offline = crypto.randomUUID();
    const stopped = trackGameRun(viewer, message('tracking:stop', offline), at(0));
    expect(trackGameRun(viewer, message('tracking:start', offline), at(30)).payload)
      .toMatchObject({ status: 'ended', sessionId: stopped.payload.sessionId });
  });

  it('does not reopen timed-out runs when their offline stop arrives', () => {
    const runId = crypto.randomUUID();
    trackGameRun(viewer, message('tracking:start', runId), at(0));
    trackGameRun(viewer, message('tracking:heartbeat', runId), at(30));
    expireGameRuns(at(150));
    trackGameRun(viewer, message('tracking:stop', runId), at(600));
    expect(row(runId)).toMatchObject({ endedAt: at(30), trackedSeconds: 30, endReason: 'stopped' });
  });

  it('scopes runs to the authenticated user and original game, and rejects hidden games', () => {
    const runId = crypto.randomUUID();
    trackGameRun(viewer, message('tracking:start', runId), at(0));
    expect(() => trackGameRun({ ...viewer, user: { ...other, role: 'user' as const, avatarOptions: null } }, message('tracking:stop', runId), at(1)))
      .toThrow('This run belongs to another player');
    expect(() => trackGameRun(viewer, message('tracking:heartbeat', runId, 'second'), at(1)))
      .toThrow('This run belongs to another game');
    expect(() => trackGameRun(viewer, message('tracking:start', crypto.randomUUID(), 'draft'), at(0)))
      .toThrow('Game not found');
  });

  it('permits cleanup but not new heartbeats after a game is unpublished', () => {
    const gameId = crypto.randomUUID();
    db.insert(games).values({ id: gameId, name: 'Temporary', type: 'fps', status: 'Published' }).run();
    const runId = crypto.randomUUID();
    trackGameRun(viewer, message('tracking:start', runId, gameId), at(0));
    db.update(games).set({ status: 'Draft' }).where(eq(games.id, gameId)).run();
    expect(() => trackGameRun(viewer, message('tracking:heartbeat', runId, gameId), at(30))).toThrow('Game not found');
    expect(trackGameRun(viewer, message('tracking:stop', runId, gameId), at(45)).payload.status).toBe('ended');
  });

  it('serializes confirmed duration for active and ended runs instead of wall-clock duration', () => {
    const runId = crypto.randomUUID();
    trackGameRun(viewer, message('tracking:start', runId), at(0));
    trackGameRun(viewer, message('tracking:heartbeat', runId), at(30));
    const resource = () => PlaySessionResource.fromRow(row(runId), 'Published', null, 'Player', null, null);
    expect(resource().duration).toBe(30);
    expireGameRuns(at(150));
    trackGameRun(viewer, message('tracking:start', runId), at(600));
    trackGameRun(viewer, message('tracking:stop', runId), at(630));
    expect(resource().duration).toBe(60);
  });

  it('keeps manual HTTP sessions unchanged and allows the HTTP stop to terminate tracked runs', async () => {
    const manual = db.insert(playSessions).values({
      userId: player.id, gameId: 'published', startedAt: new Date(Date.now() - 60_000),
    }).returning().get()!;
    expireGameRuns(at(1000));
    expect(db.select().from(playSessions).where(eq(playSessions.id, manual.id)).get()?.endedAt).toBeNull();
    const runId = crypto.randomUUID();
    trackGameRun(viewer, message('tracking:start', runId), new Date(Date.now() - 30_000));
    const { token } = await createSession(player.id, 'desktop-basic');
    const response = await fetch(url.replace('ws://', 'http://').replace('/ws', `/api/v1/games/published/sessions/${row(runId).id}`), {
      method: 'PATCH', headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(row(runId).trackedSeconds).toBeGreaterThanOrEqual(29);
    expect(trackGameRun(viewer, message('tracking:heartbeat', runId)).payload.status).toBe('ended');
    const stats = await getSessionStats();
    expect(stats.topGames.find((game) => game.gameId === 'published')?.totalSeconds).toBeGreaterThan(0);
  });

  const server = createServer(createApp());
  const wss = initWebSocketServer(server);
  let url: string;
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    url = `ws://127.0.0.1:${address.port}/ws`;
  });
  afterAll(async () => {
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  function nextEvent(socket: InstanceType<typeof WebSocket>, type: string) {
    return new Promise<{ type: string; payload: Record<string, unknown> }>((resolve, reject) => {
      const timeout = setTimeout(() => { socket.off('message', receive); reject(new Error(`Missing ${type}`)); }, 3000);
      socket.once('close', (code, reason) => {
        clearTimeout(timeout);
        reject(new Error(`Socket closed before ${type}: ${code} ${reason.toString()}`));
      });
      function receive(data: import('ws').RawData) {
        const event = JSON.parse(data.toString());
        if (event.type !== type) return;
        clearTimeout(timeout);
        socket.off('message', receive);
        resolve(event);
      }
      socket.on('message', receive);
    });
  }
  async function connect(token: string) {
    await resolveRequestSession({ authorization: `Bearer ${token}` });
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
    const ready = await nextEvent(socket, 'connection:ready');
    expect(ready.payload.tracking).toEqual({ heartbeatMs: 30000, graceMs: 120000 });
    return socket;
  }

  it('receives process-derived UUIDs, deduplicates desktop restarts, and validates messages', async () => {
    const { token } = await createSession(player.id, 'desktop-basic');
    let socket = await connect(token);
    const runId = 'c2d0cfc1-d374-5f34-9513-d2e5ad6a8878';
    let ack = nextEvent(socket, 'tracking:ack');
    socket.send(JSON.stringify(message('tracking:start', runId)));
    const started = await ack;
    await new Promise<void>((resolve) => { socket.once('close', resolve); socket.close(); });
    expect(row(runId).endedAt).toBeNull();
    socket = await connect(token);
    ack = nextEvent(socket, 'tracking:ack');
    socket.send(JSON.stringify(message('tracking:start', runId)));
    expect((await ack).payload.sessionId).toBe(started.payload.sessionId);
    ack = nextEvent(socket, 'tracking:ack');
    socket.send(JSON.stringify(message('tracking:heartbeat', runId)));
    expect((await ack).payload.sessionId).toBe(started.payload.sessionId);
    const error = nextEvent(socket, 'tracking:error');
    socket.send(JSON.stringify({ type: 'tracking:start', payload: { runId: 'not-a-uuid', gameId: 'published', userId: other.id } }));
    expect((await error).payload.code).toBe('VALIDATION_ERROR');
    ack = nextEvent(socket, 'tracking:ack');
    socket.send(JSON.stringify(message('tracking:stop', runId)));
    expect((await ack).payload.status).toBe('ended');
    socket.terminate();
  });

  it('rejects unauthenticated sockets and rechecks revoked credentials on each tracking message', async () => {
    const unauthenticated = new WebSocket(url);
    const rejected = await new Promise<number>((resolve) => unauthenticated.once('close', resolve));
    expect(rejected).toBe(4001);
    const { session, token } = await createSession(player.id, 'desktop-basic');
    const socket = await connect(token);
    await invalidateSession(session.id);
    const closed = new Promise<number>((resolve) => socket.once('close', resolve));
    socket.send(JSON.stringify(message('tracking:start', crypto.randomUUID())));
    expect(await closed).toBe(4001);
  });

  it('pushes filtered session rows and stats on subscribe, start, heartbeat, stop and reconnect', async () => {
    const { token } = await createSession(player.id, 'desktop-basic');
    let socket = await connect(token);
    try {
      let snapshot = nextEvent(socket, 'sessions:snapshot');
      socket.send(JSON.stringify({ type: 'sessions:subscribe', payload: { mode: 'active', page: 1, perPage: 100 } }));
      expect((await snapshot).payload).toMatchObject({
        items: expect.any(Array), stats: { activeSessions: expect.any(Number) },
      });
      const runId = crypto.randomUUID();
      snapshot = nextEvent(socket, 'sessions:snapshot');
      trackGameRun(viewer, message('tracking:start', runId));
      const started = (await snapshot).payload;
      expect(started.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: row(runId).id, duration: 0 })]));
      snapshot = nextEvent(socket, 'sessions:snapshot');
      trackGameRun(viewer, message('tracking:heartbeat', runId));
      expect((await snapshot).payload.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: row(runId).id })]));
      snapshot = nextEvent(socket, 'sessions:snapshot');
      trackGameRun(viewer, message('tracking:stop', runId));
      expect((await snapshot).payload.items).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: row(runId).id })]));
      await new Promise<void>((resolve) => { socket.once('close', resolve); socket.close(); });
      socket = await connect(token);
      snapshot = nextEvent(socket, 'sessions:snapshot');
      socket.send(JSON.stringify({ type: 'sessions:subscribe', payload: { page: 1, perPage: 100 } }));
      expect((await snapshot).payload.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: row(runId).id, endedAt: expect.any(String) }),
      ]));
    } finally {
      socket.terminate();
    }
  });
}
