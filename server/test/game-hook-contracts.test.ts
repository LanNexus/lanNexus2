import { afterAll, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

if (process.env.GAME_HOOK_TEST_CHILD !== '1') {
  it('isolates hook HTTP, migration and portability contracts from active data', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'game-hooks-'));
    try {
      await mkdir(path.join(root, 'src', 'db'), { recursive: true });
      await symlink(new URL('../src/db/migrations', import.meta.url).pathname, path.join(root, 'src', 'db', 'migrations'));
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: new URL('..', import.meta.url).pathname,
        env: {
          ...process.env, GAME_HOOK_TEST_CHILD: '1', LAN_NEXUS_ROOT: root,
          DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error',
          API_PREFIX: '/api/v1', REPO_SSRF_DENY_PRIVATE: 'false',
        },
        stdout: 'pipe', stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
} else {
  const { Database } = await import('bun:sqlite');
  const { createApp } = await import('@/app');
  const { db } = await import('@/db/client');
  const { agents, games, repos, serverConfigs, servers, users } = await import('@/db/schema');
  const { createSession } = await import('@/auth/session');
  const { createGameSchema, updateGameSchema, importGameSchema } = await import('@/modules/games/games.validation');
  const { repoManifestSchema, buildGameInsert } = await import('@/modules/repos/importer/manifest-map');
  const { importGameFromRepo } = await import('@/modules/repos/importer/importer.service');
  const { importGameFromPath } = await import('@/modules/games/games.import');
  const { parseManifest } = await import('../../repo/src/ingest/manifest');
  const { eq } = await import('drizzle-orm');
  const { default: AdmZip } = await import('adm-zip');
  const server = createApp().listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing hook HTTP test port');
  const origin = `http://127.0.0.1:${address.port}/api/v1/games`;
  const admin = db.insert(users).values({ email: 'hooks@example.test', role: 'admin' }).returning().get()!;
  const headers = { Cookie: `session=${(await createSession(admin.id)).token}`, 'Content-Type': 'application/json' };
  const request = (url: string, method = 'GET', body?: object) => fetch(url, {
    method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const scripts = {
    prePlay: 'let prepared = "raw hook";\r\nawait prepare(prepared);\n',
    prePlayBlockly: { blocks: { languageVersion: 0, blocks: [{ type: 'text', id: 'hook-text', fields: { TEXT: 'raw hook' } }] } },
    play: 'await run(executable, { value: prepared });\n',
    playBlockly: { blocks: { blocks: [{ type: 'run', id: 'raw-play' }] } },
    join: 'await run(executable, { connect: gameServerIp, value: prepared });\n',
    joinBlockly: { blocks: { blocks: [{ type: 'run', id: 'raw-join' }] } },
  };
  const stored = (id: string) => db.select().from(games).where(eq(games.id, id)).get()!;
  async function create(body: object = {}) {
    const response = await request(origin, 'POST', { name: 'Hook game', type: 'FPS', ...body });
    expect(response.status).toBe(201);
    return await response.json() as { id: string };
  }
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('lets only admins convert a repository game without changing its content', async () => {
    const game = await create(scripts);
    db.update(games).set({ sourceRepoId: 7, sourceGameId: 'remote-game', sourceRepoGeneration: 'generation',
      sourceRevision: 2, sourceRevisionDigest: 'digest', archive: '/uploads/games/archives/example.zip' })
      .where(eq(games.id, game.id)).run();
    const user = db.insert(users).values({ email: 'player@example.test', role: 'user' }).returning().get()!;
    const userToken = (await createSession(user.id)).token;
    expect((await fetch(`${origin}/${game.id}/take-over`, { method: 'POST' })).status).toBe(401);
    expect((await fetch(`${origin}/${game.id}/take-over`, { method: 'POST', headers: { Cookie: `session=${userToken}` } })).status).toBe(403);
    expect(stored(game.id).sourceRepoId).toBe(7);
    const response = await request(`${origin}/${game.id}/take-over`, 'POST');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: game.id, sourceRepoId: null, sourceGameId: null,
      sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null });
    expect(stored(game.id)).toMatchObject({ ...scripts, archive: '/uploads/games/archives/example.zip',
      sourceRepoId: null, sourceGameId: null, sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null });
    expect((await request(`${origin}/missing/take-over`, 'POST')).status).toBe(404);
  });

  it('converts only server provenance and keeps agent, runtime state and config files', async () => {
    const game = await create();
    const agent = db.insert(agents).values({ name: 'Conversion host', os: 'Linux', ip: '192.0.2.1' }).returning().get()!;
    const server = db.insert(servers).values({ name: 'Curated server', gameId: game.id, agentId: agent.id,
      sourceRepoId: 7, sourceServerId: 'remote', sourceRepoGeneration: 'generation', sourceRevision: 3,
      sourceRevisionDigest: 'digest', status: 'running', isInstalled: true, pid: 123, play: 'run();',
      playBlockly: { blocks: { blocks: [] } }, serverConfig: { mode: 'custom' }, archive: '/archive.zip' }).returning().get()!;
    const config = db.insert(serverConfigs).values({ serverId: server.id, name: 'Config', filename: 'server.cfg',
      path: '/test/server.cfg', url: '/uploads/servers/configs/server.cfg' }).returning().get()!;
    const player = db.insert(users).values({ email: 'server-player@example.test', role: 'user' }).returning().get()!;
    const token = (await createSession(player.id)).token;
    const url = `${origin.replace(/\/games$/, '/servers')}/${server.id}/convert`;
    expect((await fetch(url, { method: 'POST' })).status).toBe(401);
    expect((await fetch(url, { method: 'POST', headers: { Cookie: `session=${token}` } })).status).toBe(403);
    expect(db.select().from(servers).where(eq(servers.id, server.id)).get()?.sourceRepoId).toBe(7);
    const response = await request(url, 'POST');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: server.id, gameName: 'Hook game', agentName: agent.name,
      sourceRepoId: null, sourceServerId: null, sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null });
    expect(db.select().from(servers).where(eq(servers.id, server.id)).get()).toMatchObject({
      agentId: agent.id, status: 'running', isInstalled: true, pid: 123, play: 'run();',
      playBlockly: { blocks: { blocks: [] } }, serverConfig: { mode: 'custom' }, archive: '/archive.zip',
      sourceRepoId: null, sourceServerId: null, sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null });
    expect(db.select().from(serverConfigs).where(eq(serverConfigs.id, config.id)).get()).toEqual(config);
    expect((await request(url.replace(`/${server.id}/`, '/999999/'), 'POST')).status).toBe(404);
  });

  it('adds nullable game-only columns without rewriting legacy raw scripts', async () => {
    const sqlite = new Database(':memory:');
    try {
      const directory = new URL('../src/db/migrations/', import.meta.url);
      const journal = await Bun.file(new URL('meta/_journal.json', directory)).json() as { entries: { tag: string }[] };
      let seeded = false;
      for (const { tag } of journal.entries) {
        sqlite.exec(await Bun.file(new URL(`${tag}.sql`, directory)).text());
        const columns = sqlite.query<{ name: string }, []>('PRAGMA table_info(games)').all();
        if (!seeded && columns.some(({ name }) => name === 'join') && !columns.some(({ name }) => name === 'pre_play')) {
          sqlite.run('INSERT INTO games (id, name, type, play, "join", created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)',
            ['legacy-hook', 'Legacy', 'FPS', scripts.play, scripts.join]);
          seeded = true;
        }
      }
      expect(seeded).toBe(true);
      expect(sqlite.query('SELECT pre_play, pre_play_blockly, play, "join" FROM games WHERE id = ?').get('legacy-hook'))
        .toEqual({ pre_play: null, pre_play_blockly: null, play: scripts.play, join: scripts.join });
      expect(sqlite.query<{ name: string }, []>('PRAGMA table_info(servers)').all()
        .some(({ name }) => name === 'pre_play' || name === 'pre_play_blockly')).toBe(false);
    } finally {
      sqlite.close();
    }
  });

  it('HTTP create persists raw hook and Join; omission preserves and null clears independently', async () => {
    const legacy = await create();
    expect(stored(legacy.id)).toMatchObject({ prePlay: null, prePlayBlockly: null, join: null, joinBlockly: null });
    const game = await create(scripts);
    expect(stored(game.id)).toMatchObject(scripts);
    expect((await request(`${origin}/${game.id}`, 'PATCH', { name: 'Renamed' })).status).toBe(200);
    expect(stored(game.id)).toMatchObject(scripts);
    expect((await request(`${origin}/${game.id}`, 'PATCH', { prePlay: null })).status).toBe(200);
    expect(stored(game.id)).toMatchObject({ ...scripts, prePlay: null });
    expect((await request(`${origin}/${game.id}`, 'PATCH', { prePlayBlockly: null, join: null, joinBlockly: null })).status).toBe(200);
    expect(stored(game.id)).toMatchObject({ prePlay: null, prePlayBlockly: null, join: null, joinBlockly: null, play: scripts.play });
    expect((await request(`${origin}/${game.id}`, 'PATCH', { prePlay: ' \r\n', prePlayBlockly: {} })).status).toBe(200);
    expect(stored(game.id)).toMatchObject({ prePlay: ' \r\n', prePlayBlockly: {} });
    const cloned = await create({ ...scripts, name: 'Clone' });
    expect(stored(cloned.id)).toMatchObject(scripts);
    expect(cloned.id).not.toBe(game.id);
  });

  it('serves combined launch commands while editor round trips preserve raw commands', async () => {
    const game = await create(scripts);
    const response = await request(`${origin}/${game.id}`);
    expect(response.status).toBe(200);
    const serialized = await response.json() as typeof scripts & { playCommand: string; joinCommand: string };
    expect(serialized.play).toBe(`${scripts.prePlay}\n;\n{\n${scripts.play}\n}\n`);
    expect(serialized.join).toBe(`${scripts.prePlay}\n;\n{\n${scripts.join}\n}\n`);
    expect(serialized.playCommand).toBe(scripts.play);
    expect(serialized.joinCommand).toBe(scripts.join);
    const saved = await request(`${origin}/${game.id}`, 'PATCH', {
      prePlay: serialized.prePlay, prePlayBlockly: serialized.prePlayBlockly,
      play: serialized.playCommand, join: serialized.joinCommand,
      playBlockly: serialized.playBlockly, joinBlockly: serialized.joinBlockly,
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject(serialized);
    expect(stored(game.id)).toMatchObject(scripts);
  });

  it('rejects acquisition blocks even nested, disabled or shadowed, on every hook input path', async () => {
    const game = await create(scripts);
    for (const block of [
      { type: 'get_or_start_server' },
      { type: 'controls_if', inputs: { DO0: { block: { type: 'get_or_start_server', enabled: false } } } },
      { type: 'text_print', inputs: { TEXT: { shadow: { type: 'get_or_start_server' } } } },
      { type: 'text', next: { block: { type: 'get_or_start_server', disabled: true } } },
    ]) {
      const prePlayBlockly = { blocks: { blocks: [block] } };
      expect(createGameSchema.safeParse({ name: 'Invalid', type: 'FPS', prePlayBlockly }).success).toBe(false);
      expect(updateGameSchema.safeParse({ prePlayBlockly }).success).toBe(false);
      expect(importGameSchema.safeParse({ rawgId: '1', overrides: { prePlayBlockly } }).success).toBe(false);
      expect(repoManifestSchema.safeParse({ id: 'remote', name: 'Invalid', type: 'FPS', prePlayBlockly }).success).toBe(false);
      expect((await request(origin, 'POST', { name: 'Invalid', type: 'FPS', prePlayBlockly })).status).toBe(400);
      expect((await request(`${origin}/${game.id}`, 'PATCH', { prePlayBlockly })).status).toBe(400);
    }
    expect(stored(game.id)).toMatchObject(scripts);
    expect(updateGameSchema.parse({ prePlay: 'await getOrStartServer();' })).toEqual({ prePlay: 'await getOrStartServer();' });
    expect(updateGameSchema.safeParse({ prePlay: 'x'.repeat(100_001) }).success).toBe(false);
    expect(updateGameSchema.parse({ prePlay: null, prePlayBlockly: null })).toEqual({ prePlay: null, prePlayBlockly: null });
  });

  it('preserves raw fields through ZIP, repo passthrough, direct/repo imports and a repeated export', async () => {
    const source = await create(scripts);
    const response = await request(`${origin}/${source.id}/export`);
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    const zip = new AdmZip(bytes);
    const manifestBytes = zip.getEntry('manifest.json')!.getData();
    const remote = parseManifest(manifestBytes);
    expect(remote).toMatchObject(scripts);
    expect(remote).not.toHaveProperty('playCommand');
    expect(remote).not.toHaveProperty('joinCommand');
    expect(buildGameInsert(repoManifestSchema.parse(remote), { images: new Map(), archives: new Map() }, { newId: 'mapped' }))
      .toMatchObject(scripts);
    const file = path.join(process.env.LAN_NEXUS_ROOT!, 'hooks.zip');
    await Bun.write(file, bytes);
    const direct = await importGameFromPath(file);
    expect(direct).toMatchObject({ ...scripts, sourceRepoId: null, sourceGameId: null });
    expect(direct.id).not.toBe(source.id);
    const remoteServer = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      fetch(req) {
        const pathname = new URL(req.url).pathname;
        if (pathname === `/games/${source.id}/manifest`) return new Response(manifestBytes, { headers: { 'Content-Type': 'application/json' } });
        if (pathname === `/games/${source.id}/download`) return new Response(bytes);
        return new Response('Not found', { status: 404 });
      },
    });
    try {
      const repo = db.insert(repos).values({ name: 'Hook fixture', baseUrl: remoteServer.url.origin }).returning().get()!;
      const imported = await importGameFromRepo(repo.id, source.id);
      expect(stored(imported.id)).toMatchObject({ ...scripts, sourceRepoId: repo.id, sourceGameId: source.id });
      const again = await request(`${origin}/${imported.id}/export`);
      expect(again.status).toBe(200);
      const roundTrip = new AdmZip(Buffer.from(await again.arrayBuffer()));
      expect(JSON.parse(roundTrip.readAsText('manifest.json'))).toMatchObject(scripts);
      expect(stored(source.id)).toMatchObject(scripts);
    } finally {
      await remoteServer.stop(true);
    }
  });

  it('legacy and explicit-null manifests import null hooks; large and blank hook sources remain exact', async () => {
    const base = { id: 'legacy', name: 'Legacy', type: 'FPS', play: scripts.play, join: scripts.join };
    for (const extra of [{}, { prePlay: null, prePlayBlockly: null }]) {
      const zip = new AdmZip();
      zip.addFile('manifest.json', Buffer.from(JSON.stringify({ ...base, ...extra })));
      const file = path.join(process.env.LAN_NEXUS_ROOT!, 'legacy.zip');
      await Bun.write(file, zip.toBuffer());
      const imported = await importGameFromPath(file);
      expect(imported).toMatchObject({ prePlay: null, prePlayBlockly: null, play: scripts.play, join: scripts.join });
    }
    for (const prePlay of ['', ' \r\n', 'x'.repeat(100_000)]) {
      const manifest = repoManifestSchema.parse({ ...base, prePlay });
      expect(buildGameInsert(manifest, { images: new Map(), archives: new Map() }, { newId: crypto.randomUUID() }).prePlay).toBe(prePlay);
    }
  });
}