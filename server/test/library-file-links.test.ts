import { afterAll, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import path from 'node:path';

// Real migrations, authentication and routers, isolated from live data and other tests.
if (process.env.LIBRARY_LINKS_TEST_CHILD !== '1') {
  it('enforces attachment visibility, authorization and shared-file ownership through real HTTP routes', async () => {
    const root = await mkdtemp('/tmp/opencode/library-links-');
    try {
      await mkdir(path.join(root, 'src/db'), { recursive: true });
      await symlink(new URL('../src/db/migrations', import.meta.url).pathname, path.join(root, 'src/db/migrations'));
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: new URL('..', import.meta.url).pathname,
        env: { ...process.env, LIBRARY_LINKS_TEST_CHILD: '1', LAN_NEXUS_ROOT: root,
          DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', API_PREFIX: '/api/v1' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 30_000);
} else {
  const { default: express } = await import('express');
  const { default: AdmZip } = await import('adm-zip');
  const { gamesRouter } = await import('../src/modules/games/games.routes');
  const { serversRouter } = await import('../src/modules/servers/servers.routes');
  const { libraryFilesRouter } = await import('../src/modules/library-files/library-files.routes');
  const { LIBRARY_FILES_DIR } = await import('../src/modules/library-files/library-files.upload');
  const { errorHandler } = await import('../src/middleware/error');
  const { db } = await import('../src/db/client');
  const { agentLogs, agents, games, servers, serverConfigs, libraryFiles, gameLibraryFiles, serverLibraryFiles, users } = await import('../src/db/schema');
  const {
    SERVER_CONFIG_UPLOAD_DIR, SERVER_ARCHIVE_UPLOAD_DIR, UPLOAD_SERVER_CONFIG_BASE_URL, UPLOAD_SERVER_ARCHIVE_BASE_URL,
  } = await import('../src/middleware/upload');
  const { createSession } = await import('../src/auth/session');
  const { eq } = await import('drizzle-orm');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/games', gamesRouter);
  app.use('/api/v1/servers', serversRouter);
  app.use('/api/v1/library-files', libraryFilesRouter);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const origin = `http://127.0.0.1:${address.port}`;
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  async function credential(role: string, kind: 'web' | 'desktop-discord' = 'web'): Promise<Record<string, string>> {
    const user = db.insert(users).values({ email: `${crypto.randomUUID()}@links.test`, role }).returning().get()!;
    const { token } = await createSession(user.id, kind);
    return kind === 'web' ? { Cookie: `session=${token}` } : { Authorization: `Bearer ${token}` };
  }
  const admin = await credential('admin');
  const user = await credential('user');
  const moderator = await credential('moderator');
  const desktopAdmin = await credential('admin', 'desktop-discord');
  function game(status = 'Published', id: string = crypto.randomUUID(), icon: string | null = null) {
    return db.insert(games).values({ id, name: 'Attachment game', type: 'Custom', status, icon }).returning().get()!;
  }
  function host(gameId: string) {
    return db.insert(servers).values({ gameId, name: 'Attachment server' }).returning().get()!;
  }
  const published = game();
  const draft = game('Draft');
  const publicServer = host(published.id);
  const draftServer = host(draft.id);
  const zip = new AdmZip();
  zip.addFile('readme.txt', Buffer.from('shared library bytes\n'));
  const bytes = zip.toBuffer();
  await mkdir(LIBRARY_FILES_DIR, { recursive: true });
  async function file(name = 'Shared tools') {
    const storedFilename = `${crypto.randomUUID()}.zip`;
    await Bun.write(path.join(LIBRARY_FILES_DIR, storedFilename), bytes);
    return db.insert(libraryFiles).values({ name, description: 'Shared attachment', os: 'any',
      storedFilename, originalFilename: 'tools.zip', size: bytes.length }).returning().get()!;
  }
  const shared = await file();
  const gameUrl = (id: string) => `/api/v1/games/${id}/library-files`;
  const serverUrl = (id: number | string) => `/api/v1/servers/${id}/library-files`;
  async function request(url: string, status: number, method = 'GET', headers: Record<string, string> = {}) {
    const response = await fetch(origin + url, { method, headers });
    expect(response.status).toBe(status);
    if ((url.startsWith('/api/v1/games/') || (url.startsWith('/api/v1/servers/') && method === 'GET')) && url.includes('/library-files')) {
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    if (status === 204) { expect(await response.text()).toBe(''); return null; }
    return response.json();
  }
  async function attach(url: string, id = shared.id) {
    return request(`${url}/${id}`, 200, 'PUT', admin);
  }
  async function ids(url: string, headers: Record<string, string> = {}) {
    const result = await request(url, 200, 'GET', headers);
    return result.items.map((item: { id: number }) => item.id);
  }
  async function assertBytesRemain() {
    expect(db.select().from(libraryFiles).where(eq(libraryFiles.id, shared.id)).get()).toEqual(shared);
    expect(Buffer.from(await Bun.file(path.join(LIBRARY_FILES_DIR, shared.storedFilename)).arrayBuffer())).toEqual(bytes);
    const response = await fetch(`${origin}/api/v1/library-files/${shared.id}/download`);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  }

  it('clones server settings and shared attachments, with independently editable configs and fresh runtime state', async () => {
    const agent = db.insert(agents).values({ name: 'Clone agent', ip: '127.0.0.1', os: 'linux' }).returning().get()!;
    const source = host(game().id);
    const filename = `${crypto.randomUUID()}.cfg`;
    const configPath = path.join(SERVER_CONFIG_UPLOAD_DIR, filename);
    const configUrl = `${UPLOAD_SERVER_CONFIG_BASE_URL}/${filename}`;
    const archiveFilename = `${crypto.randomUUID()}.zip`;
    const archivePath = path.join(SERVER_ARCHIVE_UPLOAD_DIR, archiveFilename);
    const archive = `${UPLOAD_SERVER_ARCHIVE_BASE_URL}/${archiveFilename}`;
    const archiveChecksum = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    await Bun.write(configPath, 'hostname {{SERVER-NAME}}\n');
    await Bun.write(archivePath, bytes);
    const config = db.insert(serverConfigs).values({
      serverId: source.id, name: 'server.cfg', filename: 'server.cfg', description: 'Template', path: configPath, url: configUrl,
    }).returning().get()!;
    const play = `await downloadServerConfig("server.cfg", "", "server.cfg", "${configUrl}");`;
    db.update(servers).set({
      agentId: agent.id, nameAuto: true, status: 'running', installStatus: 'idle', pid: 101, currentPlayers: 2,
      isInstalled: true, autoStart: true, archive, archiveChecksum, serverPort: 26000, queryPort: 26001,
      description: 'A server to clone', serverConfig: { Name: 'Server' }, serverConfigFields: [{ key: 'Name', type: 'text' }],
      play, playBlockly: { blocks: { blocks: [{ type: 'text', fields: { TEXT: configUrl } }] } },
      install: `await downloadLibraryFile("${shared.id}", "");`,
    }).where(eq(servers.id, source.id)).run();
    await attach(serverUrl(source.id));

    const cloneUrl = `/api/v1/servers/${source.id}/clone`;
    await request(cloneUrl, 401, 'POST');
    await request(cloneUrl, 403, 'POST', moderator);
    const copied = await request(cloneUrl, 201, 'POST', admin);
    expect(copied.id).not.toBe(source.id);
    expect(copied).toMatchObject({
      name: `${source.name} (Copy)`, description: 'A server to clone', nameAuto: false, gameId: source.gameId,
      agentId: null, status: 'stopped', installStatus: 'idle', pid: null, currentPlayers: null,
      isInstalled: false, autoStart: false, archive, archiveChecksum, serverPort: 26000, queryPort: 26001,
      serverConfig: { Name: 'Server' }, serverConfigFields: [{ key: 'Name', type: 'text' }],
      install: `await downloadLibraryFile("${shared.id}", "");`,
    });
    expect(await ids(serverUrl(copied.id), admin)).toEqual([shared.id]);
    const copyConfig = db.select().from(serverConfigs).where(eq(serverConfigs.serverId, copied.id)).get()!;
    expect(copyConfig.id).not.toBe(config.id);
    expect(copyConfig.url).not.toBe(configUrl);
    expect(copied.play).toBe(play.replace(configUrl, copyConfig.url));
    expect(copied.playBlockly.blocks.blocks[0].fields.TEXT).toBe(copyConfig.url);
    expect(await Bun.file(copyConfig.path).text()).toBe('hostname {{SERVER-NAME}}\n');
    const contentUrl = `/api/v1/servers/${copied.id}/configs/${copyConfig.id}/content`;
    const { revision } = await request(contentUrl, 200, 'GET', admin);
    const updated = await fetch(origin + contentUrl, {
      method: 'PUT', headers: { ...admin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'hostname Copy\n', revision }),
    });
    expect(updated.status).toBe(200);
    expect(await Bun.file(configPath).text()).toBe('hostname {{SERVER-NAME}}\n');
    await request(`/api/v1/servers/${source.id}/archive`, 200, 'DELETE', admin);
    expect(await Bun.file(archivePath).exists()).toBe(true);
    await request(`/api/v1/servers/${copied.id}`, 204, 'DELETE', admin);
    expect(await Bun.file(archivePath).exists()).toBe(false);
    expect(await ids(serverUrl(source.id), admin)).toEqual([shared.id]);
  });

  it('cleans up config copies and does not create a server if a source config is missing', async () => {
    const source = host(game().id);
    const existingPath = path.join(SERVER_CONFIG_UPLOAD_DIR, `${crypto.randomUUID()}.cfg`);
    await Bun.write(existingPath, 'working config\n');
    const absentPath = path.join(SERVER_CONFIG_UPLOAD_DIR, `${crypto.randomUUID()}.cfg`);
    for (const filename of [existingPath, absentPath]) {
      db.insert(serverConfigs).values({
        serverId: source.id, name: path.basename(filename), filename: path.basename(filename), path: filename,
        url: `${UPLOAD_SERVER_CONFIG_BASE_URL}/${path.basename(filename)}`,
      }).run();
    }
    const before = (await readdir(SERVER_CONFIG_UPLOAD_DIR)).sort();
    await request(`/api/v1/servers/${source.id}/clone`, 409, 'POST', admin);
    expect((await readdir(SERVER_CONFIG_UPLOAD_DIR)).sort()).toEqual(before);
    expect(db.select().from(servers).where(eq(servers.gameId, source.gameId)).all()).toEqual([source]);
  });

  it('only lets admins reassign stopped servers and resets their installation on a different agent', async () => {
    const source = host(game().id);
    const oldAgent = db.insert(agents).values({ name: 'Old host', ip: '127.0.0.1', os: 'linux' }).returning().get()!;
    const newAgent = db.insert(agents).values({ name: 'New host', ip: '127.0.0.2', os: 'linux' }).returning().get()!;
    const duplicate = host(source.gameId);
    db.update(servers).set({ agentId: newAgent.id }).where(eq(servers.id, duplicate.id)).run();
    db.update(servers).set({
      agentId: oldAgent.id, status: 'running', pid: 101, isInstalled: true, currentPlayers: 2,
    }).where(eq(servers.id, source.id)).run();

    async function assign(agentId: number | null, status: number, headers = admin) {
      const response = await fetch(`${origin}/api/v1/servers/${source.id}`, {
        method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId }),
      });
      expect(response.status).toBe(status);
      return response.json();
    }
    await assign(newAgent.id, 403, moderator);
    await assign(null, 409);
    expect(await assign(oldAgent.id, 200)).toMatchObject({ isInstalled: true, status: 'running', pid: 101 });
    db.update(servers).set({ status: 'stopped', pid: null, installStatus: 'installing' }).where(eq(servers.id, source.id)).run();
    await assign(null, 409);
    db.update(servers).set({ installStatus: 'failed' }).where(eq(servers.id, source.id)).run();
    await assign(newAgent.id, 409);
    db.delete(servers).where(eq(servers.id, duplicate.id)).run();
    expect(await assign(newAgent.id, 200)).toMatchObject({
      agentId: newAgent.id, isInstalled: false, installStatus: 'idle', status: 'stopped', currentPlayers: null, pid: null,
      agent: { id: newAgent.id, name: newAgent.name, ip: newAgent.ip },
    });
    expect(await assign(null, 200)).toMatchObject({ agentId: null, agent: null, isInstalled: false });
  });

  it('returns a bounded server log history only for admins and the assigned agent', async () => {
    const source = host(game().id);
    const agent = db.insert(agents).values({ name: 'Log host', ip: '127.0.0.1', os: 'linux' }).returning().get()!;
    const other = db.insert(agents).values({ name: 'Other log host', ip: '127.0.0.2', os: 'linux' }).returning().get()!;
    const endpoint = `/api/v1/servers/${source.id}/logs`;
    db.update(servers).set({ agentId: agent.id }).where(eq(servers.id, source.id)).run();
    function log(agentId: number, message: string) {
      db.insert(agentLogs).values({ agentId, message, timestamp: new Date() }).run();
    }
    const job = crypto.randomUUID();
    for (let i = 0; i < 101; i++) log(agent.id, `[server=${source.id} job=${job} op=start] stdout: line ${i}`);
    const lifecycle = `[server=${source.id}] Status retained for retry`;
    log(agent.id, lifecycle);
    log(agent.id, `[server=${source.id}0 job=${job} op=start] stdout: different server`);
    log(agent.id, `unrelated message contains [server=${source.id} job=${job} op=start]`);
    log(other.id, `[server=${source.id} job=${job} op=start] stdout: different agent`);

    await request(endpoint, 401);
    await request(endpoint, 403, 'GET', moderator);
    await request('/api/v1/servers/999999/logs', 404, 'GET', admin);
    const response = await fetch(origin + endpoint, { headers: admin });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const { items } = await response.json();
    expect(items).toHaveLength(100);
    expect(items[0].message).toBe(lifecycle);
    expect(items[1].message).toEndWith('line 100');
    expect(items.at(-1).message).toEndWith('line 2');
    expect(items.every((item: { agentId: number }) => item.agentId === agent.id)).toBe(true);
    db.update(servers).set({ agentId: null }).where(eq(servers.id, source.id)).run();
    expect(await request(endpoint, 200, 'GET', admin)).toEqual({ items: [] });
  });

  it('lists published game and all server attachments publicly, but hides Draft games except from web admins', async () => {
    for (const url of [gameUrl(published.id), gameUrl(draft.id), serverUrl(publicServer.id), serverUrl(draftServer.id)]) {
      await attach(url);
    }
    for (const viewer of [{}, user, moderator, desktopAdmin, admin]) {
      expect(await ids(gameUrl(published.id), viewer)).toEqual([shared.id]);
      // Server detail is public even when the linked game is Draft.
      expect(await ids(serverUrl(draftServer.id), viewer)).toEqual([shared.id]);
    }
    for (const viewer of [{}, user, moderator, desktopAdmin]) {
      const hidden = await request(gameUrl(draft.id), 404, 'GET', viewer);
      const absent = await request(gameUrl(crypto.randomUUID()), 404, 'GET', viewer);
      expect(hidden).toEqual(absent);
    }
    expect(await ids(gameUrl(draft.id), admin)).toEqual([shared.id]);
    await request(gameUrl(published.id), 401, 'GET', { Cookie: 'session=invalid' });
    await assertBytesRemain();
  });

  it('shows moderators metadata for restricted server attachments without exposing library entries or download links', async () => {
    const stored = await file('Restricted download');
    db.update(libraryFiles).set({ notForDistribution: true }).where(eq(libraryFiles.id, stored.id)).run();
    const targetGame = game();
    const targetServer = host(targetGame.id);
    await attach(gameUrl(targetGame.id), stored.id);
    await attach(serverUrl(targetServer.id), stored.id);
    const endpoint = '/api/v1/library-files';
    const contentsUrl = `${endpoint}/${stored.id}/contents`;
    const missing = await request(`${endpoint}/9007199254740991/contents`, 404);
    for (const viewer of [{}, user, moderator]) {
      expect(await ids(gameUrl(targetGame.id), viewer)).toEqual([]);
      if (viewer !== moderator) expect(await ids(serverUrl(targetServer.id), viewer)).toEqual([]);
      expect(await ids(`${endpoint}?gameId=${targetGame.id}`, viewer)).toEqual([]);
      expect(await ids(`${endpoint}?serverId=${targetServer.id}`, viewer)).toEqual([]);
      expect(await request(contentsUrl, 404, 'GET', viewer)).toEqual(missing);
      const options = await request(`${endpoint}/filter-options`, 200, 'GET', viewer);
      expect(options.games.some((item: { id: string }) => item.id === targetGame.id)).toBe(false);
      expect(options.servers.some((item: { id: number }) => item.id === targetServer.id)).toBe(false);
    }
    const moderatorAttachments = await request(serverUrl(targetServer.id), 200, 'GET', moderator);
    expect(moderatorAttachments.items).toEqual([{
      id: stored.id,
      name: stored.name,
      description: stored.description,
      os: stored.os,
      originalFilename: stored.originalFilename,
      size: stored.size,
      notForDistribution: true,
    }]);
    for (const viewer of [admin, desktopAdmin]) {
      expect(await ids(gameUrl(targetGame.id), viewer)).toEqual([stored.id]);
      expect(await ids(serverUrl(targetServer.id), viewer)).toEqual([stored.id]);
      expect(await ids(`${endpoint}?gameId=${targetGame.id}&serverId=${targetServer.id}`, viewer)).toEqual([stored.id]);
      const result = await request(contentsUrl, 200, 'GET', viewer);
      expect(result.file).toMatchObject({ id: stored.id, notForDistribution: true });
      const options = await request(`${endpoint}/filter-options`, 200, 'GET', viewer);
      expect(options.games).toContainEqual({ id: targetGame.id, name: targetGame.name });
      expect(options.servers).toContainEqual({ id: targetServer.id, name: targetServer.name });
    }
    const direct = await fetch(`${origin}${endpoint}/${stored.id}/download`);
    expect(direct.status).toBe(200);
    expect(Buffer.from(await direct.arrayBuffer())).toEqual(bytes);
  });

  it('lists each file’s game and server usage without exposing Draft game links to public viewers', async () => {
    const publishedGame = game('Published', crypto.randomUUID(), '/uploads/games/published.png');
    const draftGame = game('Draft', crypto.randomUUID(), '/uploads/games/draft.png');
    const linkedServers = [host(publishedGame.id), host(draftGame.id)];
    const linked = await file('Usage chips');
    const unused = await file('Unused tools');
    for (const url of [gameUrl(publishedGame.id), gameUrl(draftGame.id), ...linkedServers.map(server => serverUrl(server.id))]) {
      await attach(url, linked.id);
    }
    const endpoint = '/api/v1/library-files';
    const linkedUrl = `${endpoint}?search=Usage%20chips&perPage=1`;
    const publicUsage = {
      games: [{ id: publishedGame.id, name: publishedGame.name, icon: publishedGame.icon }],
      servers: linkedServers.map(({ id, name, gameId }) => ({ id, name, icon: gameId === publishedGame.id ? publishedGame.icon : draftGame.icon })),
    };
    const adminUsage = {
      games: [publishedGame, draftGame].map(({ id, name, icon }) => ({ id, name, icon })).sort((a, b) => a.id.localeCompare(b.id)),
      servers: publicUsage.servers,
    };

    for (const viewer of [{}, user, moderator, desktopAdmin, { Cookie: 'session=invalid' }, admin]) {
      const response = await fetch(`${origin}${linkedUrl}`, { headers: viewer });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect((await response.json()).items).toEqual([
        expect.objectContaining({ id: linked.id, usage: viewer === admin ? adminUsage : publicUsage }),
      ]);
    }
    const result = await request(`${endpoint}?search=Unused%20tools`, 200);
    expect(result.items).toEqual([expect.objectContaining({ id: unused.id, usage: { games: [], servers: [] } })]);

    const gameOnly = await file('Usage chips game only');
    await attach(gameUrl(publishedGame.id), gameOnly.id);
    const server = linkedServers[0]!;
    expect(await ids(`${endpoint}?gameId=${publishedGame.id}`)).toEqual([gameOnly.id, linked.id]);
    expect(await ids(`${endpoint}?serverId=${server.id}`)).toEqual([linked.id]);
    const filtered = await request(`${linkedUrl}&os=any&gameId=${publishedGame.id}&serverId=${server.id}`, 200);
    expect(filtered.meta).toMatchObject({ total: 1, totalPages: 1 });
    expect(filtered.items).toEqual([expect.objectContaining({ id: linked.id, usage: publicUsage })]);
    expect(await ids(`${endpoint}?gameId=${publishedGame.id}&serverId=${server.id}&os=linux`)).toEqual([]);
    for (const viewer of [{}, user, moderator, desktopAdmin, { Cookie: 'session=invalid' }, admin]) {
      const canViewDraft = viewer === admin;
      expect(await ids(`${endpoint}?gameId=${draftGame.id}`, viewer)).toEqual(canViewDraft ? [linked.id] : []);
      const options = await request(`${endpoint}/filter-options`, 200, 'GET', viewer);
      expect(options.games.filter((option: { id: string }) => option.id === publishedGame.id)).toHaveLength(1);
      expect(options.games.some((option: { id: string }) => option.id === draftGame.id)).toBe(canViewDraft);
      expect(options.servers).toEqual(expect.arrayContaining(publicUsage.servers.map(({ id, name }) => ({ id, name }))));
    }
    await request(`${endpoint}?gameId=bad%2Fid`, 400);
    await request(`${endpoint}?serverId=0`, 400);

    await request(`${gameUrl(publishedGame.id)}/${linked.id}`, 204, 'DELETE', admin);
    expect((await request(`${linkedUrl}&serverId=${server.id}`, 200)).items[0].usage).toEqual({ ...publicUsage, games: [] });
  });

  it('serves the root PNG from a library ZIP and applies file visibility rules', async () => {
    const preview = await file('ZIP preview');
    const previewPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const archive = new AdmZip();
    archive.addFile('package/cover.png', previewPng);
    archive.addFile('package/assets/nested.png', Buffer.from('not a root image'));
    await Bun.write(path.join(LIBRARY_FILES_DIR, preview.storedFilename), archive.toBuffer());

    const response = await fetch(`${origin}/api/v1/library-files/${preview.id}/icon`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('image/png');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(previewPng);

    const restricted = await file('Restricted ZIP preview');
    const restrictedArchive = new AdmZip();
    restrictedArchive.addFile('restricted.png', previewPng);
    await Bun.write(path.join(LIBRARY_FILES_DIR, restricted.storedFilename), restrictedArchive.toBuffer());
    db.update(libraryFiles).set({ notForDistribution: true }).where(eq(libraryFiles.id, restricted.id)).run();
    const hiddenResponse = await fetch(`${origin}/api/v1/library-files/${restricted.id}/icon`);
    expect(hiddenResponse.status).toBe(404);
    const adminResponse = await fetch(`${origin}/api/v1/library-files/${restricted.id}/icon`, { headers: admin });
    expect(adminResponse.status).toBe(200);
    expect(Buffer.from(await adminResponse.arrayBuffer())).toEqual(previewPng);
  });

  it('returns safe resources with public download URLs and deterministic name/id ordering', async () => {
    const target = game();
    const later = await file('Z tools');
    const first = await file('A tools');
    const tie = await file('A tools');
    for (const row of [later, tie, first]) {
      const item = await attach(gameUrl(target.id), row.id);
      expect(item).toEqual({ id: row.id, name: row.name, description: row.description, os: row.os,
        originalFilename: row.originalFilename, size: bytes.length, sha1: row.sha1, createdAt: row.createdAt.toISOString(),
        downloadUrl: `/api/v1/library-files/${row.id}/download` });
      expect(item).not.toHaveProperty('storedFilename');
      expect(item).not.toHaveProperty('path');
    }
    expect(await ids(gameUrl(target.id))).toEqual([first.id, tie.id, later.id]);
    const result = await request(gameUrl(target.id), 200);
    expect(JSON.stringify(result)).not.toContain(LIBRARY_FILES_DIR);
    expect(JSON.stringify(result)).not.toContain(first.storedFilename);
    expect(await ids(gameUrl(game().id))).toEqual([]);
    expect(await ids(serverUrl(host(target.id).id))).toEqual([]);
  });

  it('requires admin authentication before write validation and does not mutate links on rejected requests', async () => {
    const before = { games: db.select().from(gameLibraryFiles).all(), servers: db.select().from(serverLibraryFiles).all() };
    for (const url of [gameUrl(published.id), serverUrl(publicServer.id)]) {
      for (const method of ['PUT', 'DELETE']) {
        for (const [viewer, status] of [[{}, 401], [user, 403], [moderator, 403], [{ Cookie: 'session=invalid' }, 401]] as const) {
          await request(`${url}/not-an-id`, status, method, viewer);
          await request(`${url}/${shared.id}`, status, method, viewer);
        }
      }
    }
    expect({ games: db.select().from(gameLibraryFiles).all(), servers: db.select().from(serverLibraryFiles).all() }).toEqual(before);
  });

  it('rejects malformed IDs and unsafe integers while accepting UUID and legacy game identifiers', async () => {
    const invalidNumbers = ['0', '-1', '1.5', '1oops', 'NaN', 'Infinity', '9007199254740992'];
    for (const id of invalidNumbers) {
      await request(serverUrl(id), 400);
      for (const method of ['PUT', 'DELETE']) {
        await request(`${serverUrl(id)}/${shared.id}`, 400, method, admin);
        for (const url of [gameUrl(published.id), serverUrl(publicServer.id)]) {
          await request(`${url}/${id}`, 400, method, admin);
        }
      }
    }
    for (const id of ['bad%20id', 'bad%2Fid', 'x'.repeat(65)]) {
      await request(gameUrl(id), 400);
      for (const method of ['PUT', 'DELETE']) await request(`${gameUrl(id)}/${shared.id}`, 400, method, admin);
    }
    const legacy = game('Published', 'Legacy_game-123');
    await attach(gameUrl(legacy.id));
    expect(await ids(gameUrl(legacy.id))).toEqual([shared.id]);
    await request(serverUrl(Number.MAX_SAFE_INTEGER), 404);
    await request(`${gameUrl(published.id)}/${Number.MAX_SAFE_INTEGER}`, 404, 'PUT', admin);
  });

  it('reports missing parents/files, and makes attach and scoped detach idempotent', async () => {
    const otherGame = game();
    const otherServer = host(otherGame.id);
    const urls = [gameUrl(published.id), gameUrl(otherGame.id), serverUrl(publicServer.id), serverUrl(otherServer.id)];
    for (const url of urls) { await attach(url); await attach(url); expect(await ids(url)).toEqual([shared.id]); }
    for (const url of [gameUrl(crypto.randomUUID()), serverUrl(999999)]) {
      await request(url, 404);
      for (const method of ['PUT', 'DELETE']) await request(`${url}/${shared.id}`, 404, method, admin);
    }
    for (const url of urls) {
      await request(`${url}/999999`, 404, 'PUT', admin);
      // Detach is a no-op even when the library entry no longer exists.
      await request(`${url}/999999`, 204, 'DELETE', admin);
    }
    for (const url of [gameUrl(otherGame.id), serverUrl(otherServer.id)]) {
      await request(`${url}/${shared.id}`, 204, 'DELETE', admin);
      await request(`${url}/${shared.id}`, 204, 'DELETE', admin);
      expect(await ids(url)).toEqual([]);
    }
    expect(await ids(gameUrl(published.id))).toEqual([shared.id]);
    expect(await ids(serverUrl(publicServer.id))).toEqual([shared.id]);
    await assertBytesRemain();
  });

  it('deleting a server or game cascades only their associations, retaining shared entries and downloadable bytes', async () => {
    const doomedGame = game();
    const doomedServer = host(doomedGame.id);
    const cascadingServer = host(doomedGame.id);
    await attach(gameUrl(doomedGame.id));
    await attach(serverUrl(doomedServer.id));
    await attach(serverUrl(cascadingServer.id));
    await request(`/api/v1/servers/${doomedServer.id}`, 204, 'DELETE', admin);
    expect(db.select().from(serverLibraryFiles).where(eq(serverLibraryFiles.serverId, doomedServer.id)).all()).toEqual([]);
    expect(await ids(gameUrl(doomedGame.id))).toEqual([shared.id]);
    await assertBytesRemain();
    await request(`/api/v1/games/${doomedGame.id}`, 204, 'DELETE', admin);
    expect(db.select().from(servers).where(eq(servers.gameId, doomedGame.id)).all()).toEqual([]);
    expect(db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, doomedGame.id)).all()).toEqual([]);
    expect(db.select().from(serverLibraryFiles).where(eq(serverLibraryFiles.serverId, cascadingServer.id)).all()).toEqual([]);
    expect(await ids(gameUrl(published.id))).toEqual([shared.id]);
    expect(await ids(serverUrl(publicServer.id))).toEqual([shared.id]);
    await assertBytesRemain();
  });

  it('cascades links when a library row is deleted without deleting the parent records or other links', async () => {
    const removed = await file('Removed tools');
    await attach(gameUrl(published.id), removed.id);
    await attach(serverUrl(publicServer.id), removed.id);
    db.delete(libraryFiles).where(eq(libraryFiles.id, removed.id)).run();
    expect(db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.libraryFileId, removed.id)).all()).toEqual([]);
    expect(db.select().from(serverLibraryFiles).where(eq(serverLibraryFiles.libraryFileId, removed.id)).all()).toEqual([]);
    expect(await ids(gameUrl(published.id))).toEqual([shared.id]);
    expect(await ids(serverUrl(publicServer.id))).toEqual([shared.id]);
    await assertBytesRemain();
  });

  it('bulk-deletes only unlinked library files and requires an admin', async () => {
    const gameLinked = await file('Game-linked tools');
    const serverLinked = await file('Server-linked tools');
    const orphan = await file('Unlinked tools');
    await attach(gameUrl(published.id), gameLinked.id);
    await attach(serverUrl(publicServer.id), serverLinked.id);

    const countEndpoint = '/api/v1/library-files/unlinked/count';
    await request(countEndpoint, 401);
    await request(countEndpoint, 403, 'GET', user);
    const count = await request(countEndpoint, 200, 'GET', admin);
    expect(count.count).toBeGreaterThan(0);

    const endpoint = '/api/v1/library-files/unlinked';
    await request(endpoint, 401, 'DELETE');
    await request(endpoint, 403, 'DELETE', user);
    const result = await request(endpoint, 200, 'DELETE', admin);

    expect(result.deleted).toBe(count.count);
    expect(db.select().from(libraryFiles).where(eq(libraryFiles.id, orphan.id)).get()).toBeUndefined();
    expect(db.select().from(libraryFiles).where(eq(libraryFiles.id, gameLinked.id)).get()).toBeDefined();
    expect(db.select().from(libraryFiles).where(eq(libraryFiles.id, serverLinked.id)).get()).toBeDefined();
    expect(db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.libraryFileId, gameLinked.id)).all()).toHaveLength(1);
    expect(db.select().from(serverLibraryFiles).where(eq(serverLibraryFiles.libraryFileId, serverLinked.id)).all()).toHaveLength(1);
    expect(await Bun.file(path.join(LIBRARY_FILES_DIR, orphan.storedFilename)).exists()).toBe(false);
    expect(await Bun.file(path.join(LIBRARY_FILES_DIR, gameLinked.storedFilename)).exists()).toBe(true);
    expect(await Bun.file(path.join(LIBRARY_FILES_DIR, serverLinked.storedFilename)).exists()).toBe(true);
  });
}
