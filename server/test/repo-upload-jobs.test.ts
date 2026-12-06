import { afterAll, expect, it } from 'bun:test';
import AdmZip from 'adm-zip';
import { eq } from 'drizzle-orm';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { RepoUploadJob } from '../src/modules/repos/upload-jobs.service';

// A separate process prevents other suites' module mocks and database state
// from replacing the real transfer, HTTP, and WebSocket stack exercised here.
if (process.env.REPO_UPLOAD_JOBS_TEST_CHILD !== '1') {
  it('runs background repository upload contracts against an isolated HTTP stack', async () => {
    const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'repo-upload-test-'));
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      cwd: new URL('..', import.meta.url).pathname,
      env: { ...process.env, TMPDIR: temporaryRoot, REPO_UPLOAD_JOBS_TEST_CHILD: '1', DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', REPO_SSRF_DENY_PRIVATE: 'false', REPO_UPLOAD_TIMEOUT_MS: '60000' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const killOwnChildIfAlive = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    };
    const timer = setTimeout(killOwnChildIfAlive, 50_000);
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally {
      clearTimeout(timer);
      killOwnChildIfAlive();
      await child.exited;
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  }, 60_000);
} else {
  const { createApp } = await import('../src/app');
  const { db } = await import('../src/db/client');
  const { games, repos, servers, users } = await import('../src/db/schema');
  const { createSession } = await import('../src/auth/session');
  const { initWebSocketServer } = await import('../src/ws');
  const { acquireTransfer } = await import('../src/shared/utils/transfer-admission');
  const { listRepoUploadJobs, startRepoUploadJob } = await import('../src/modules/repos/upload-jobs.service');
  const { WebSocket } = await import('ws');

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
  }
  async function until(predicate: () => boolean, label: string) {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
      await Bun.sleep(5);
    }
  }
  const incoming: { pathname: string; bytes: number; body: Buffer; contentType: string | null; generation: string | null; expectedRevision: string | null; authorization: string | null; respond: (response: Response) => void }[] = [];
  const remote = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) {
      const body = Buffer.from(await req.arrayBuffer());
      const response = deferred<Response>();
      incoming.push({
        pathname: new URL(req.url).pathname, bytes: body.byteLength, body,
        contentType: req.headers.get('content-type'), generation: req.headers.get('x-repo-generation'),
        expectedRevision: req.headers.get('x-repo-expected-revision'),
        authorization: req.headers.get('authorization'), respond: response.resolve,
      });
      return response.promise;
    },
  });
  const server = createApp().listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
  const origin = `http://127.0.0.1:${address.port}`;
  const wss = initWebSocketServer(server);
  const admin = db.insert(users).values({ email: 'upload-admin@example.test', role: 'admin' }).returning().get()!;
  const user = db.insert(users).values({ email: 'upload-user@example.test', role: 'user' }).returning().get()!;
  const adminCookie = `session=${(await createSession(admin.id)).token}`;
  const userCookie = `session=${(await createSession(user.id)).token}`;
  const repo = db.insert(repos).values({ name: 'Upload target', baseUrl: remote.url.origin, authToken: 'private-upload-token' }).returning().get()!;
  const otherRepo = db.insert(repos).values({ name: 'Other target', baseUrl: `${remote.url.origin}/other`, authToken: 'another-token' }).returning().get()!;
  const newGame = (archive?: string) => db.insert(games).values({ id: crypto.randomUUID(), name: 'Background game', type: 'custom', ...(archive ? { archive } : {}) }).returning().get()!;
  const endpoint = (repoId = repo.id) => `${origin}/api/v1/repos/${repoId}/games/upload-jobs`;
  const request = (method: string, body?: object, cookie = adminCookie, repoId = repo.id) => fetch(endpoint(repoId), {
    method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const syncUpload = (gameId: string) => fetch(`${origin}/api/v1/repos/${repo.id}/games/upload`, {
    method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ gameId }),
  });
  const current = (id: string) => listRepoUploadJobs(repo.id).items.find(job => job.id === id)!;
  async function terminal(id: string) {
    await until(() => current(id)?.status !== 'running', 'terminal job');
    return current(id);
  }
  const sockets: InstanceType<typeof WebSocket>[] = [];
  async function connect(cookie: string) {
    const messages: { type: string; payload: { instanceId: string; job: RepoUploadJob } }[] = [];
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { headers: { Cookie: cookie } });
    sockets.push(socket);
    socket.on('message', data => messages.push(JSON.parse(data.toString())));
    await until(() => messages.some(message => message.type === 'connection:ready'), 'authenticated socket');
    return messages;
  }
  afterAll(async () => {
    for (const socket of sockets) socket.terminate();
    for (const pending of incoming) pending.respond(new Response('closed', { status: 500 }));
    remote.stop(true);
    await new Promise<void>(resolve => wss.close(() => resolve()));
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('accepts before a transfer settles, deduplicates active work, survives browser closure, and publishes admin-only ordered phases', async () => {
    const adminEvents = await connect(adminCookie);
    const userEvents = await connect(userCookie);
    const game = newGame();
    const before = incoming.length;
    // Separate client connection can be destroyed without touching the worker.
    const { request: httpRequest, Agent } = await import('node:http');
    const agent = new Agent({ keepAlive: true });
    const accepted = await new Promise<{ status: number; body: { instanceId: string; job: RepoUploadJob } }>((resolve, reject) => {
      const req = httpRequest(endpoint(), { method: 'POST', agent, headers: { Cookie: adminCookie, 'Content-Type': 'application/json' } }, res => {
        let text = '';
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end(JSON.stringify({ gameId: game.id }));
    });
    agent.destroy();
    expect(accepted.status).toBe(202);
    expect(accepted.body.job).toMatchObject({ status: 'running', phase: 'preparing', revision: 1, error: null, finishedAt: null });
    await until(() => incoming.length === before + 1, 'remote upload');
    expect(incoming[before]!.authorization).toBe('Bearer private-upload-token');
    const duplicate = await request('POST', { gameId: game.id });
    expect(duplicate.status).toBe(202);
    expect((await duplicate.json()).job.id).toBe(accepted.body.job.id);
    const sync = await syncUpload(game.id);
    expect(sync.status).toBe(409);
    expect(incoming.length).toBe(before + 1);
    expect(current(accepted.body.job.id).status).toBe('running');
    incoming[before]!.respond(Response.json({ id: game.id, name: game.name }));
    const done = await terminal(accepted.body.job.id);
    expect(done).toMatchObject({ status: 'succeeded', phase: 'finalizing', error: null });
    expect(done.progress).toEqual({
      sentBytes: incoming[before]!.bytes, totalBytes: incoming[before]!.bytes, estimatedSeconds: 0,
    });
    expect(done.finishedAt).not.toBeNull();
    await until(() => adminEvents.some(event => event.payload?.job?.id === done.id && event.payload.job.status === 'succeeded'), 'terminal notification');
    const events = adminEvents.filter(event => event.type === 'repo:upload:updated' && event.payload.job.id === done.id);
    expect(events.map(event => [event.payload.job.phase, event.payload.job.status])).toEqual([
      ['preparing', 'running'], ['preparing', 'running'], ['preparing', 'running'],
      ['uploading', 'running'], ['finalizing', 'running'], ['finalizing', 'succeeded'],
    ]);
    expect(events.map(event => event.payload.job.revision)).toEqual([1, 2, 3, 4, 5, 6]);
    const plannedSize = events[1]!.payload.job.preparation!.totalBytes;
    expect(events[1]!.payload.job.preparation).toEqual({
      writtenBytes: 0, totalBytes: plannedSize, estimatedSeconds: null,
    });
    expect(events[2]!.payload.job.preparation).toEqual({
      writtenBytes: plannedSize, totalBytes: plannedSize, estimatedSeconds: 0,
    });
    expect(events.every(event => event.payload.instanceId === accepted.body.instanceId)).toBe(true);
    expect(userEvents.filter(event => event.type === 'repo:upload:updated')).toEqual([]);
    expect(JSON.stringify(events)).not.toContain(repo.authToken!);
    const snapshot = listRepoUploadJobs(repo.id);
    snapshot.items.find(job => job.id === done.id)!.status = 'failed';
    expect(current(done.id)).toEqual(done);
    await Bun.sleep(20);
    expect(current(done.id)).toEqual(done);
  });

  it.each([
    { label: 'synchronous first rejects background', first: 'sync', second: 'background' },
    { label: 'background first rejects synchronous', first: 'background', second: 'sync' },
    { label: 'synchronous first rejects synchronous', first: 'sync', second: 'sync' },
  ])('$label while the accepted upload is unresolved', async ({ first, second }) => {
    const game = newGame();
    const before = incoming.length;
    const primary = first === 'sync' ? syncUpload(game.id) : request('POST', { gameId: game.id });
    let backgroundId: string | undefined;
    try {
      if (first === 'background') {
        const accepted = await primary;
        expect(accepted.status).toBe(202);
        backgroundId = (await accepted.json()).job.id;
      }
      // The remote has consumed the complete ZIP but deliberately withholds its
      // response, so the first reservation is held throughout the second POST.
      await until(() => incoming.length === before + 1, 'delayed first upload');
      const jobIds = listRepoUploadJobs(repo.id).items.map(job => job.id);
      const rejected = await (second === 'sync' ? syncUpload(game.id) : request('POST', { gameId: game.id }));
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ code: 'CONFLICT' });
      expect(incoming.length).toBe(before + 1);
      expect(listRepoUploadJobs(repo.id).items.map(job => job.id)).toEqual(jobIds);
    } finally {
      incoming[before]?.respond(Response.json({ id: game.id, name: game.name }));
      const response = await primary;
      if (first === 'sync') {
        expect(response.status).toBe(201);
        expect(await response.json()).toMatchObject({ id: game.id });
      } else if (backgroundId) {
        expect((await terminal(backgroundId)).status).toBe('succeeded');
      }
    }
  });

  it('rejects shared capacity before recording acceptance and reuses slots only after worker settlement', async () => {
    const release = acquireTransfer();
    const game = newGame();
    const before = incoming.length;
    try {
      const accepted = await (await request('POST', { gameId: game.id })).json();
      await until(() => incoming.length === before + 1, 'held upload');
      const count = listRepoUploadJobs(repo.id).items.length;
      const another = newGame();
      expect((await request('POST', { gameId: another.id })).status).toBe(503);
      expect(listRepoUploadJobs(repo.id).items.length).toBe(count);
      expect((await request('POST', { gameId: game.id })).status).toBe(202);
      incoming[before]!.respond(new Response('private-upload-token /secret/path upstream trace', { status: 500 }));
      const failed = await terminal(accepted.job.id);
      expect(failed).toMatchObject({ status: 'failed', error: { code: 'UPLOAD_FAILED', outcomeUnknown: true } });
      expect(JSON.stringify(failed)).not.toMatch(/private-upload-token|secret\/path|upstream trace/);
      // Preparation failure exercises staging cleanup without another network request.
      const bad = newGame(`/uploads/games/missing-${crypto.randomUUID()}.zip`);
      const next = await request('POST', { gameId: bad.id });
      expect(next.status).toBe(202);
      expect(await terminal((await next.json()).job.id)).toMatchObject({ status: 'failed', error: { outcomeUnknown: false } });
      const reusable = acquireTransfer();
      reusable();
    } finally { release(); }
  });

  it('enforces authentication, validates inputs, and creates no jobs for missing repo, game, or token', async () => {
    const game = newGame();
    const noToken = db.insert(repos).values({ name: 'No token', baseUrl: `${remote.url.origin}/no-token` }).returning().get()!;
    const before = listRepoUploadJobs(repo.id);
    for (const method of ['GET', 'POST']) {
      expect((await request(method, method === 'POST' ? { gameId: game.id } : undefined, '')).status).toBe(401);
      expect((await request(method, method === 'POST' ? { gameId: game.id } : undefined, userCookie)).status).toBe(403);
    }
    expect((await request('POST', { gameId: 'contains space' })).status).toBe(400);
    expect((await request('POST', { gameId: 'not-a-uuid' })).status).toBe(404);
    expect((await request('POST', { gameId: crypto.randomUUID() })).status).toBe(404);
    expect((await request('POST', { gameId: game.id }, adminCookie, 999999)).status).toBe(404);
    expect((await request('GET', undefined, adminCookie, 999999)).status).toBe(404);
    expect((await request('POST', { gameId: game.id }, adminCookie, noToken.id)).status).toBe(400);
    expect(listRepoUploadJobs(repo.id)).toEqual(before);
    expect(listRepoUploadJobs(noToken.id).items).toEqual([]);
    const response = await request('GET');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(before);
    expect(listRepoUploadJobs(otherRepo.id).items).toEqual([]);
  });

  it('bounds global history to 100 while retaining active jobs and permits retry after terminal failure', async () => {
    const activeGame = newGame();
    const before = incoming.length;
    const active = startRepoUploadJob(repo, activeGame);
    await until(() => incoming.length === before + 1, 'active upload during eviction');
    const bad = newGame(`/uploads/games/missing-${crypto.randomUUID()}.zip`);
    let firstId = '';
    let lastId = '';
    for (let i = 0; i < 105; i++) {
      const result = startRepoUploadJob(otherRepo, bad);
      if (i === 0) firstId = result.job.id;
      lastId = result.job.id;
      await until(() => listRepoUploadJobs(otherRepo.id).items.find(job => job.id === result.job.id)?.status === 'failed', 'failed preparation');
    }
    const retained = [...listRepoUploadJobs(repo.id).items, ...listRepoUploadJobs(otherRepo.id).items];
    expect(retained.length).toBe(100);
    expect(retained.some(job => job.id === firstId)).toBe(false);
    expect(retained.some(job => job.id === active.job.id && job.status === 'running')).toBe(true);
    expect(listRepoUploadJobs(otherRepo.id).items[0]!.id).toBe(lastId);
    incoming[before]!.respond(Response.json({ id: activeGame.id, name: activeGame.name }));
    expect((await terminal(active.job.id)).status).toBe('succeeded');
  }, 30_000);

  it('runs server uploads in the background and exposes progress through the shared snapshot', async () => {
    const server = db.insert(servers).values({ name: 'Dedicated server', gameId: newGame().id }).returning().get()!;
    const prefix = `${origin}/api/v1/repos/${repo.id}`;
    const upload = (suffix: string, cookie = adminCookie) => fetch(`${prefix}/servers/${suffix}`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverId: String(server.id) }),
    });
    const snapshot = () => fetch(`${prefix}/upload-jobs`, { headers: { Cookie: adminCookie } });
    expect((await upload('upload-jobs', userCookie)).status).toBe(403);
    const events = await connect(adminCookie);
    const before = incoming.length;
    const accepted = await upload('upload-jobs');
    expect(accepted.status).toBe(202);
    const { job, instanceId } = await accepted.json();
    expect(job).toMatchObject({ kind: 'server', serverId: String(server.id), phase: 'preparing', progress: null });
    await until(() => incoming.length === before + 1, 'server upload');
    const remote = incoming[before]!;
    try {
      expect(remote.pathname).toBe('/servers');
      const duplicate = await upload('upload-jobs');
      expect((await duplicate.json()).job.id).toBe(job.id);
      expect((await upload('upload')).status).toBe(409);
      const gameSnapshot = await request('GET');
      expect(gameSnapshot.status).toBe(200);
      expect((await gameSnapshot.json()).items.some((item: RepoUploadJob) => item.id === job.id)).toBe(false);
      await until(() => current(job.id).phase === 'finalizing', 'repository confirmation');
      const saved = await (await snapshot()).json();
      expect(saved.instanceId).toBe(instanceId);
      expect(saved.items.find((item: RepoUploadJob) => item.id === job.id)).toMatchObject({
        status: 'running', phase: 'finalizing',
        preparation: { writtenBytes: expect.any(Number), totalBytes: expect.any(Number), estimatedSeconds: 0 },
        progress: { sentBytes: remote.bytes, totalBytes: remote.bytes },
      });
    } finally {
      remote.respond(Response.json({ id: String(server.id), name: server.name }));
    }
    expect(await terminal(job.id)).toMatchObject({ status: 'succeeded' });
    await until(() => events.some(event => event.type === 'repo:server-upload:updated' &&
      event.payload.job.id === job.id && event.payload.job.status === 'succeeded'), 'server upload completed');
  });

  it.each(['game', 'server'] as const)('publishes %s versions with isolated targets, conflict handling and cleanup', async kind => {
    const game = newGame();
    const dedicated = db.insert(servers).values({ name: 'Publication server', gameId: game.id }).returning().get()!;
    const generation = crypto.randomUUID();
    const target = { itemId: `remote-${kind}-one`, generation, expectedLatestRevision: 3 };
    const other = { ...target, itemId: `remote-${kind}-two`, expectedLatestRevision: 4 };
    const source = kind === 'game' ? { gameId: game.id } : { serverId: String(dedicated.id) };
    const send = (suffix: 'upload' | 'upload-jobs', value: unknown) => fetch(`${origin}/api/v1/repos/${repo.id}/${kind}s/${suffix}`, {
      method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...source, target: value }),
    });
    for (const invalid of [
      { ...target, itemId: '../bad' }, { ...target, itemId: 'a'.repeat(65) },
      { ...target, generation: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }, { ...target, generation: 'aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa' },
      { ...target, expectedLatestRevision: 0 }, { ...target, expectedLatestRevision: '3' },
      { ...target, expectedLatestRevision: Number.MAX_SAFE_INTEGER + 1 }, { itemId: target.itemId }, { ...target, extra: true },
    ]) {
      expect((await send('upload-jobs', invalid)).status).toBe(400);
      expect((await send('upload', invalid)).status).toBe(400);
    }
    const before = incoming.length;
    const first = await send('upload-jobs', target);
    expect(first.status).toBe(202);
    const firstJob = (await first.json()).job;
    const duplicate = await send('upload-jobs', target);
    expect((await duplicate.json()).job.id).toBe(firstJob.id);
    const second = await send('upload-jobs', other);
    expect(second.status).toBe(202);
    const secondJob = (await second.json()).job;
    expect(secondJob.id).not.toBe(firstJob.id);
    await until(() => incoming.length === before + 2, 'two publication uploads');
    const requests = incoming.slice(before);
    try {
      for (const expected of [target, other]) {
        const request = requests.find(item => item.pathname === `/${kind}s/${expected.itemId}/versions`)!;
        expect(request.authorization).toBe('Bearer private-upload-token');
        expect(request.generation).toBe(expected.generation);
        expect(request.expectedRevision).toBe(String(expected.expectedLatestRevision));
        const boundary = request.contentType!.match(/boundary=([^;]+)/)![1]!;
        const start = request.body.indexOf(Buffer.from('\r\n\r\n')) + 4;
        const end = request.body.lastIndexOf(Buffer.from(`\r\n--${boundary}--\r\n`));
        const zip = new AdmZip(request.body.subarray(start, end));
        const manifest = JSON.parse(zip.getEntry(kind === 'game' ? 'manifest.json' : 'game-server.json')!.getData().toString());
        expect(manifest.id).toBe(expected.itemId);
        expect(manifest).not.toHaveProperty('status');
      }
      expect((await send('upload', target)).status).toBe(409);
      requests.find(item => item.pathname.includes(target.itemId))!.respond(new Response('secret upstream conflict', { status: 409 }));
      requests.find(item => item.pathname.includes(other.itemId))!.respond(Response.json({ id: other.itemId, name: 'Remote' }));
      expect(await terminal(firstJob.id)).toMatchObject({ status: 'failed', target, error: { code: 'CONFLICT', outcomeUnknown: false } });
      expect(await terminal(secondJob.id)).toMatchObject({ status: 'succeeded', target: other });
      const retry = send('upload', target);
      await until(() => incoming.length === before + 3, 'publication retry');
      incoming[before + 2]!.respond(new Response('secret upstream conflict', { status: 409 }));
      const stale = await retry;
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: 'CONFLICT' });
      const synchronous = send('upload', other);
      await until(() => incoming.length === before + 4, 'synchronous publication');
      incoming[before + 3]!.respond(Response.json({ id: other.itemId, name: 'Remote' }));
      const completed = await synchronous;
      expect(completed.status).toBe(201);
      expect(await completed.json()).toMatchObject({ id: other.itemId });
      expect(db.select().from(games).where(eq(games.id, game.id)).get()!.id).toBe(game.id);
      expect(db.select().from(servers).where(eq(servers.id, dedicated.id)).get()!.id).toBe(dedicated.id);
      expect((await readdir(tmpdir())).filter(name => name.startsWith('lannexus-export-') || name.startsWith('lannexus-artwork-'))).toEqual([]);
      const releaseFirst = acquireTransfer();
      const releaseSecond = acquireTransfer();
      releaseFirst();
      releaseSecond();
    } finally {
      for (const request of incoming.slice(before)) request.respond(new Response('closed', { status: 500 }));
    }
  });

  it.each(['game', 'server'] as const)('keeps %s publication jobs with different revisions distinct', async kind => {
    const game = newGame();
    const dedicated = db.insert(servers).values({ name: 'Revision server', gameId: game.id }).returning().get()!;
    const target = { itemId: 'same-target', generation: crypto.randomUUID(), expectedLatestRevision: 1 };
    const source = kind === 'game' ? { gameId: game.id } : { serverId: String(dedicated.id) };
    const send = (revision: number) => fetch(`${origin}/api/v1/repos/${repo.id}/${kind}s/upload-jobs`, {
      method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...source, target: { ...target, expectedLatestRevision: revision } }),
    });
    const before = incoming.length;
    const first = (await (await send(1)).json()).job;
    const second = (await (await send(2)).json()).job;
    expect(first.id).not.toBe(second.id);
    try {
      await until(() => incoming.length === before + 2, 'different revision uploads');
      for (const request of incoming.slice(before)) request.respond(Response.json({ id: target.itemId, name: 'Remote' }));
      expect((await terminal(first.id)).status).toBe('succeeded');
      expect((await terminal(second.id)).status).toBe('succeeded');
    } finally {
      for (const request of incoming.slice(before)) request.respond(new Response('closed', { status: 500 }));
    }
  });

  it.each(['game', 'server'] as const)('does not follow a cross-origin %s publication redirect', async kind => {
    let leaked = false;
    const destination = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() { leaked = true; return new Response('unexpected'); } });
    const game = newGame();
    const dedicated = db.insert(servers).values({ name: 'Redirect server', gameId: game.id }).returning().get()!;
    const target = { itemId: 'redirect', generation: crypto.randomUUID(), expectedLatestRevision: 1 };
    const source = kind === 'game' ? { gameId: game.id } : { serverId: String(dedicated.id) };
    const before = incoming.length;
    try {
      const pending = fetch(`${origin}/api/v1/repos/${repo.id}/${kind}s/upload`, {
        method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...source, target }),
      });
      await until(() => incoming.length === before + 1, 'redirecting publication');
      incoming[before]!.respond(new Response(null, { status: 307, headers: { location: destination.url.href } }));
      expect((await pending).status).toBe(400);
      expect(leaked).toBe(false);
    } finally {
      incoming[before]?.respond(new Response('closed', { status: 500 }));
      destination.stop(true);
    }
  });

  it.each(['game', 'server'] as const)('publishes a %s to the real repo with optimistic revision checks', async kind => {
    const { createTestContext } = await import('../../repo/tests/helpers/app');
    const context = createTestContext({ REPO_AUTH_TOKEN: 'actual-repo-token' });
    const listener = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: context.app.fetch });
    const realRepo = db.insert(repos).values({ name: 'Real repo', baseUrl: listener.url.origin, authToken: 'actual-repo-token' }).returning().get()!;
    const game = newGame();
    const dedicated = db.insert(servers).values({ name: 'Real publication server', gameId: game.id }).returning().get()!;
    const itemId = `existing-${kind}`;
    const zip = new AdmZip();
    zip.addFile(kind === 'game' ? 'manifest.json' : 'game-server.json', Buffer.from(JSON.stringify({
      id: itemId, name: 'Original', ...(kind === 'game' ? { type: 'custom' } : { gameId: game.id }),
    })));
    const form = new FormData();
    form.append('file', new Blob([zip.toBuffer()], { type: 'application/zip' }), 'initial.zip');
    try {
      expect((await fetch(`${listener.url.origin}/${kind}s`, {
        method: 'POST', headers: { authorization: 'Bearer actual-repo-token' }, body: form,
      })).status).toBe(201);
      const versions = async () => (await (await fetch(`${listener.url.origin}/${kind}s/${itemId}/versions`)).json()).items;
      const initial = await versions();
      expect(initial).toHaveLength(1);
      const target = { itemId, generation: initial[0].generation, expectedLatestRevision: 1 };
      const source = kind === 'game' ? { gameId: game.id } : { serverId: String(dedicated.id) };
      const send = (targetValue: typeof target) => fetch(`${origin}/api/v1/repos/${realRepo.id}/${kind}s/upload`, {
        method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...source, target: targetValue }),
      });
      const published = await send(target);
      expect(published.status).toBe(201);
      expect(await published.json()).toMatchObject({ id: itemId, name: kind === 'game' ? game.name : dedicated.name });
      const next = await versions();
      expect(next.map((version: { revision: number }) => version.revision)).toEqual([2, 1]);
      expect(next[0].generation).toBe(target.generation);
      expect((await send(target)).status).toBe(409);
      expect((await send({ ...target, generation: crypto.randomUUID(), expectedLatestRevision: 2 })).status).toBe(409);
      expect(await versions()).toEqual(next);
      const manifest = await (await fetch(`${listener.url.origin}/${kind}s/${itemId}/manifest`)).json();
      expect(manifest.id).toBe(itemId);
      expect(db.select().from(games).where(eq(games.id, game.id)).get()!.id).toBe(game.id);
      expect(db.select().from(servers).where(eq(servers.id, dedicated.id)).get()!.id).toBe(dedicated.id);
    } finally {
      listener.stop(true);
      context.cleanup();
    }
  });
}
