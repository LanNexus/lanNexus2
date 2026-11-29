import { afterAll, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, stat, symlink } from 'node:fs/promises';
import path from 'node:path';

// No module mocks or live application data: migrate a fresh in-memory database
// in a child process, with all disk writes redirected to a disposable APP_ROOT.
if (process.env.LIBRARY_FILES_TEST_CHILD !== '1') {
  it('serves the file library through real auth, multipart storage and public downloads', async () => {
    const root = await mkdtemp('/tmp/opencode/library-http-');
    try {
      await mkdir(path.join(root, 'src/db'), { recursive: true });
      await symlink(new URL('../src/db/migrations', import.meta.url).pathname, path.join(root, 'src/db/migrations'));
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: new URL('..', import.meta.url).pathname,
        env: { ...process.env, LIBRARY_FILES_TEST_CHILD: '1', LAN_NEXUS_ROOT: root,
          DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', API_PREFIX: '/api/v1',
           ARCHIVE_UPLOAD_MAX_BYTES: '1', SERVER_IMPORT_MAX_BYTES: '1', LIBRARY_URL_IMPORT_MAX_BYTES: '1048576' },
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
  const { libraryFilesRouter } = await import('../src/modules/library-files/library-files.routes');
  const { LIBRARY_FILES_DIR, libraryFilePath } = await import('../src/modules/library-files/library-files.upload');
  const { errorHandler } = await import('../src/middleware/error');
  const { db } = await import('../src/db/client');
  const { gameLibraryFiles, games, libraryFiles, serverLibraryFiles, servers, users } = await import('../src/db/schema');
  const { prepareLibraryFiles } = await import('../src/modules/library-files/library-files.bundle');
  const { backfillLibraryFileHashes } = await import('../src/modules/library-files/library-files.backfill');
  const { createSession } = await import('../src/auth/session');
  const { acquireTransfer } = await import('../src/shared/utils/transfer-admission');
  const { eq } = await import('drizzle-orm');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/library-files', libraryFilesRouter);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const origin = `http://127.0.0.1:${address.port}`;
  const endpoint = `${origin}/api/v1/library-files`;
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  async function cookie(role: string) {
    const user = db.insert(users).values({ email: `${role}@library.test`, role }).returning().get()!;
    return `session=${(await createSession(user.id)).token}`;
  }
  const admin = await cookie('admin');
  const user = await cookie('user');
  const zip = new AdmZip();
  zip.addFile('readme.txt', Buffer.from('public download bytes\n'));
  const bytes = zip.toBuffer();
  const sha1 = createHash('sha1').update(bytes).digest('hex');
  const metadata = [['name', ' Tools 100%_ '], ['description', ' Useful downloads '], ['os', 'linux']];
  function multipart(fields = metadata, data: Uint8Array | null = bytes, filename = 'Tools.ZIP') {
    const body = new FormData();
    // File first ensures metadata failures exercise cleanup after disk storage.
    if (data) body.append('file', new Blob([data]), filename);
    for (const [key, value] of fields) body.append(key!, value!);
    return body;
  }
  const upload = (body: FormData) => fetch(endpoint, { method: 'POST', headers: { Cookie: admin }, body });
  const snapshot = async () => ({ rows: db.select().from(libraryFiles).all(), files: (await readdir(LIBRARY_FILES_DIR)).sort() });

  it('resolves only generated private ZIP filenames', () => {
    expect(libraryFilePath(`${crypto.randomUUID()}.zip`)).not.toBeNull();
    for (const filename of ['../secret.zip', '/etc/passwd', 'file.zip', `${crypto.randomUUID()}.zip\n`]) {
      expect(libraryFilePath(filename)).toBeNull();
    }
  });

  it('denies anonymous and nonadmin requests before multipart parsing or transfer admission', async () => {
    const first = acquireTransfer(); const second = acquireTransfer();
    try {
      for (const [Cookie, status] of [[undefined, 401], [user, 403]] as const) {
        const response = await fetch(endpoint, { method: 'POST', headers: {
          ...(Cookie ? { Cookie } : {}), 'Content-Type': 'multipart/form-data; boundary=broken',
        }, body: 'not even valid multipart' });
        expect(response.status).toBe(status);
        await response.text();
      }
      expect(await snapshot()).toEqual({ rows: [], files: [] });
    } finally { first(); second(); }
  });

  it('migrates the schema and persists a valid ZIP independently of game/server byte caps', async () => {
    const response = await upload(multipart());
    expect(response.status).toBe(201);
    const item = await response.json();
    expect(item).toMatchObject({ name: 'Tools 100%_', description: 'Useful downloads', os: 'linux', size: bytes.length, sha1, originalFilename: 'Tools.ZIP' });
    expect(item.createdAt).toEqual(expect.any(String));
    expect(item.downloadUrl).toBe(`/api/v1/library-files/${item.id}/download`);
    expect(item).not.toHaveProperty('storedFilename');
    expect(item).not.toHaveProperty('path');
    const detailUrl = `${endpoint}/${item.id}`;
    expect((await fetch(detailUrl)).status).toBe(401);
    expect((await fetch(detailUrl, { headers: { Cookie: user } })).status).toBe(403);
    const detail = await fetch(detailUrl, { headers: { Cookie: admin } });
    expect(detail.status).toBe(200);
    expect(await detail.json()).toEqual(item);
    expect((await fetch(`${endpoint}/9007199254740991`, { headers: { Cookie: admin } })).status).toBe(404);
    const row = db.select().from(libraryFiles).where(eq(libraryFiles.id, item.id)).get()!;
    expect(row.sha1).toBe(sha1);
    const stored = path.join(LIBRARY_FILES_DIR, row.storedFilename);
    expect(Buffer.from(await Bun.file(stored).arrayBuffer())).toEqual(bytes);
    if (process.platform !== 'win32') expect((await stat(stored)).mode & 0o777).toBe(0o600);

    // Simulate a row whose ZIP was stored before the SHA-1 migration.
    const condition = eq(libraryFiles.id, item.id);
    db.update(libraryFiles).set({ sha1: null }).where(condition).run();
    await backfillLibraryFileHashes(new AbortController().signal);
    expect(db.select().from(libraryFiles).where(condition).get()).toEqual(row);
  });

  it('rejects invalid, repeated and unexpected metadata and malformed ZIPs without orphan files or rows', async () => {
    const before = await snapshot();
    const bodies = [
      multipart(metadata.filter(([key]) => key !== 'os')),
      multipart([...metadata, ['unexpected', 'value']]),
      multipart([['name', 'one'], ['name', 'two'], ['os', 'any']]),
      multipart([['name', ' '], ['description', 'text'], ['os', 'any']]),
      multipart([['name', 'x'], ['description', 'text'], ['os', 'bsd']]),
      multipart(metadata, Buffer.from('not a ZIP')),
      multipart(metadata, Buffer.from([0x50, 0x4b, 3, 4])),
      multipart(metadata, bytes, 'fake.txt'),
      multipart(metadata, null),
    ];
    for (const body of bodies) {
      const response = await upload(body);
      expect(response.status).toBe(400);
      await response.text();
      expect(await snapshot()).toEqual(before);
    }
    // Failed ingestions must release both transfer slots.
    const first = acquireTransfer(); const second = acquireTransfer(); first(); second();
  });

  it('lists publicly with combined OS/search, literal wildcard escaping and pagination', async () => {
    for (const [name, os] of [['Other tools', 'windows'], ['Tools 100 percent', 'linux']]) {
      const response = await upload(multipart([['name', name!], ['description', 'text'], ['os', os!]]));
      expect(response.status).toBe(201); await response.text();
    }
    const listed = await fetch(`${endpoint}?search=${encodeURIComponent('100%_')}&os=linux`);
    expect(listed.status).toBe(200);
    const result = await listed.json();
    expect(result.items.map((item: { name: string }) => item.name)).toEqual(['Tools 100%_']);
    expect(result.meta).toMatchObject({ total: 1, page: 1 });
    const page = await (await fetch(`${endpoint}?perPage=1&page=2`)).json();
    expect(page.items).toHaveLength(1);
    expect(page.meta).toMatchObject({ total: 3, totalPages: 3, page: 2 });
    const empty = await (await fetch(`${endpoint}?os=macos`)).json();
    expect(empty.items).toEqual([]); expect(empty.meta.total).toBe(0);
  });

  it('streams public downloads, HEAD and byte ranges with attachment and nosniff headers', async () => {
    const row = db.select().from(libraryFiles).all()[0]!;
    const url = `${endpoint}/${row.id}/download`;
    const full = await fetch(url);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-disposition')).toContain('attachment;');
    expect(full.headers.get('content-disposition')).toContain('Tools.ZIP');
    expect(full.headers.get('x-content-type-options')).toBe('nosniff');
    expect(full.headers.get('content-type')).toContain('application/zip');
    expect(Buffer.from(await full.arrayBuffer())).toEqual(bytes);
    const head = await fetch(url, { method: 'HEAD' });
    expect(head.status).toBe(200); expect(head.headers.get('content-length')).toBe(String(bytes.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    const range = await fetch(url, { headers: { Range: 'bytes=1-5' } });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-range')).toBe(`bytes 1-5/${bytes.length}`);
    expect(Buffer.from(await range.arrayBuffer())).toEqual(bytes.subarray(1, 6));
    const invalid = await fetch(url, { headers: { Range: `bytes=${bytes.length + 1}-` } });
    expect(invalid.status).toBe(416); await invalid.text();
    expect((await fetch(`${endpoint}/999999/download`)).status).toBe(404);
    expect((await fetch(`${endpoint}/1oops/download`)).status).toBe(400);
    await rm(path.join(LIBRARY_FILES_DIR, row.storedFilename));
    expect((await fetch(url)).status).toBe(404);
  });

  // Include an accented character outside Latin-1 so Express must supply the
  // RFC 5987 filename*, rather than only a Latin-1-compatible filename fallback.
  it.each(['café.zip', 'Téléchargements-été-œ.zip', '日本語ツール.zip'])('preserves Unicode filename %s from multipart upload to public download', async filename => {
    const before = await snapshot();
    const response = await upload(multipart(metadata, bytes, filename));
    expect(response.status).toBe(201);
    const item = await response.json();
    const row = db.select().from(libraryFiles).where(eq(libraryFiles.id, item.id)).get()!;
    try {
      expect(item.originalFilename).toBe(filename);
      expect(row.originalFilename).toBe(filename);
      const download = await fetch(`${origin}${item.downloadUrl}`);
      expect(download.status).toBe(200);
      const disposition = download.headers.get('content-disposition');
      expect(disposition).toContain('attachment;');
      const extendedFilename = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      expect(extendedFilename).toBeDefined();
      expect(decodeURIComponent(extendedFilename!)).toBe(filename);
      expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
    } finally {
      await rm(path.join(LIBRARY_FILES_DIR, row.storedFilename), { force: true });
      db.delete(libraryFiles).where(eq(libraryFiles.id, row.id)).run();
    }
    expect(await snapshot()).toEqual(before);
  });

  it('edits metadata and replaces the ZIP at the same URL without breaking attachments or active exports', async () => {
    const item = await (await upload(multipart())).json();
    const row = db.select().from(libraryFiles).where(eq(libraryFiles.id, item.id)).get()!;
    const game = db.insert(games).values({
      id: crypto.randomUUID(), name: 'Linked game', type: 'Custom', status: 'Published',
    }).returning().get()!;
    const server = db.insert(servers).values({ name: 'Linked server', gameId: game.id }).returning().get()!;
    db.insert(gameLibraryFiles).values({ gameId: game.id, libraryFileId: item.id }).run();
    db.insert(serverLibraryFiles).values({ serverId: server.id, libraryFileId: item.id }).run();
    const patch = (body: FormData, Cookie = admin, id = item.id) => fetch(`${endpoint}/${id}`, {
      method: 'PATCH', headers: Cookie ? { Cookie } : {}, body,
    });
    const oldDownload = await fetch(`${origin}${item.downloadUrl}`);
    const oldEtag = oldDownload.headers.get('etag')!;
    await oldDownload.arrayBuffer();
    const before = await snapshot();
    expect((await patch(multipart(), '')).status).toBe(401);
    expect((await patch(multipart(), user)).status).toBe(403);
    expect((await patch(multipart(), admin, 999999)).status).toBe(404);
    expect((await patch(multipart([], Buffer.from('invalid ZIP')))).status).toBe(400);
    expect(await snapshot()).toEqual(before);

    const metadataUpdate = await patch(multipart([['name', ' Revised tools ']], null));
    expect(metadataUpdate.status).toBe(200);
    expect(await metadataUpdate.json()).toMatchObject({ ...item, name: 'Revised tools' });
    expect((await snapshot()).files).toEqual(before.files);

    const updatedZip = new AdmZip();
    updatedZip.addFile('readme.txt', Buffer.from('public changed bytes!\n'));
    const replacement = updatedZip.toBuffer();
    const oldPath = libraryFilePath(row.storedFilename)!;
    const prepared = await prepareLibraryFiles('game', game.id);
    try {
      const response = await patch(multipart([], replacement, 'New tools.zip'));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        id: item.id, name: 'Revised tools', downloadUrl: item.downloadUrl, originalFilename: 'New tools.zip',
        size: replacement.length, sha1: createHash('sha1').update(replacement).digest('hex'), createdAt: item.createdAt,
      });
      expect(Buffer.from(await Bun.file(oldPath).arrayBuffer())).toEqual(bytes);
      const download = await fetch(`${origin}${item.downloadUrl}`, { headers: { 'If-None-Match': oldEtag } });
      expect(download.status).toBe(200);
      expect(Buffer.from(await download.arrayBuffer())).toEqual(replacement);
      const serverExport = await prepareLibraryFiles('server', server.id);
      try {
        expect(serverExport.manifest.items).toMatchObject([{ name: 'Revised tools', originalFilename: 'New tools.zip' }]);
      } finally {
        await serverExport.release();
      }
    } finally {
      await prepared.release();
    }
    expect(await Bun.file(oldPath).exists()).toBe(false);
    expect(db.select().from(gameLibraryFiles).all()).toContainEqual({ gameId: game.id, libraryFileId: item.id });
    expect(db.select().from(serverLibraryFiles).all()).toContainEqual({ serverId: server.id, libraryFileId: item.id });
  });

  it('shares nested folders publicly, files uploads atomically, and imports older browser folders without overwriting assignments', async () => {
    const folders = `${endpoint}/folders`;
    const json = (url: string, method: string, body: Record<string, unknown>, Cookie = admin) =>
      fetch(url, { method, headers: { Cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect((await json(folders, 'POST', { name: 'Tools' }, user)).status).toBe(403);
    expect((await json(folders, 'POST', { name: 'Tools', parentId: 999999 })).status).toBe(404);
    const rootResponse = await json(folders, 'POST', { name: ' Halo ' });
    expect(rootResponse.status).toBe(201);
    const root = await rootResponse.json();
    expect(root).toMatchObject({ name: 'Halo', parentId: null });
    expect((await json(folders, 'POST', { name: 'halo' })).status).toBe(409);
    const childResponse = await json(folders, 'POST', { name: 'Halo', parentId: root.id });
    expect(childResponse.status).toBe(201);
    const child = await childResponse.json();
    const renamed = await json(`${folders}/${child.id}`, 'PATCH', { name: 'Maps' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ id: child.id, name: 'Maps', parentId: root.id });
    const publicFolders = await fetch(folders);
    expect(publicFolders.status).toBe(200);
    expect((await publicFolders.json()).items).toEqual([root, { ...child, name: 'Maps' }]);

    const before = await snapshot();
    expect((await upload(multipart([...metadata, ['folderId', '999999']]))).status).toBe(404);
    expect(await snapshot()).toEqual(before);
    const uploaded = await upload(multipart([...metadata, ['folderId', String(child.id)]]));
    expect(uploaded.status).toBe(201);
    const item = await uploaded.json();
    expect(item.folderId).toBe(child.id);
    const list = await (await fetch(`${endpoint}?folderId=${child.id}&os=linux&perPage=1`)).json();
    expect(list.items).toEqual([expect.objectContaining({ id: item.id, folderId: child.id })]);
    expect(list.meta.total).toBe(1);
    expect((await (await fetch(`${endpoint}?folderId=${root.id}`)).json()).items).toEqual([]);
    expect((await fetch(`${endpoint}?folderId=0`)).status).toBe(400);
    expect((await fetch(`${folders}/${root.id}`, { method: 'DELETE', headers: { Cookie: admin } })).status).toBe(409);

    const unfiled = before.rows.find(row => row.folderId === null)!;
    const legacy = { folders: [{ name: 'halo', fileIds: [unfiled.id, item.id, 999999] }] };
    expect((await json(`${folders}/import`, 'POST', legacy)).status).toBe(204);
    expect((await json(`${folders}/import`, 'POST', legacy)).status).toBe(204);
    expect(db.select().from(libraryFiles).where(eq(libraryFiles.id, unfiled.id)).get()?.folderId).toBe(root.id);
    expect(db.select().from(libraryFiles).where(eq(libraryFiles.id, item.id)).get()?.folderId).toBe(child.id);

    const move = await fetch(`${endpoint}/${item.id}`, { method: 'PATCH', headers: { Cookie: admin }, body: multipart([['folderId', 'null']], null) });
    expect(move.status).toBe(200);
    expect(await move.json()).toMatchObject({ folderId: null, downloadUrl: item.downloadUrl });
    const moveBack = await fetch(`${endpoint}/${item.id}`, { method: 'PATCH', headers: { Cookie: admin }, body: multipart([['folderId', String(child.id)]], null) });
    expect(moveBack.status).toBe(200);
    expect((await fetch(`${folders}/${child.id}`, { method: 'DELETE', headers: { Cookie: admin } })).status).toBe(204);
    expect(db.select().from(libraryFiles).where(eq(libraryFiles.id, item.id)).get()?.folderId).toBeNull();
    const download = await fetch(`${origin}${item.downloadUrl}`);
    expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
  });

  it('downloads URL imports, hides marked files from public listings, and keeps direct downloads working', async () => {
    const url = 'https://1.1.1.1/redirect?token=admin-only';
    const upstreamRequests: { url: string; host: string | null; proxy: unknown }[] = [];
    const realFetch = fetch;
    const upstream = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const target = new URL(String(input));
      if (target.hostname !== '1.1.1.1' && target.hostname !== '1.0.0.1') return realFetch(input, init);
      upstreamRequests.push({ url: target.href, host: new Headers(init?.headers).get('host'), proxy: init?.proxy });
      if (target.pathname === '/redirect') return Response.redirect('https://1.0.0.1/files/download');
      if (target.pathname === '/not-zip') return new Response('<html>not an archive</html>');
      if (target.pathname === '/too-large') return new Response(bytes, { headers: { 'Content-Length': '1048577' } });
      if (target.pathname === '/blocked-redirect') return Response.redirect('http://localhost:3000/');
      return new Response(bytes, { headers: { 'Content-Disposition': 'attachment; filename="Remote Maps.zip"' } });
    });
    const submit = (sourceUrl: string, cookie = admin) => fetch(`${endpoint}/import`, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceUrl, notForDistribution: true }),
    });
    try {
      const before = await snapshot();
      expect((await submit(url, user)).status).toBe(403);
      expect((await submit('http://localhost/file.zip')).status).toBe(400);
      expect(upstreamRequests).toEqual([]);
      expect((await submit('https://1.1.1.1/blocked-redirect')).status).toBe(400);
      expect((await submit('https://1.1.1.1/not-zip')).status).toBe(400);
      expect((await submit('https://1.1.1.1/too-large')).status).toBe(400);
      expect(await snapshot()).toEqual(before);
      upstreamRequests.length = 0;

      const response = await submit(url);
      expect(response.status).toBe(201);
      const file = await response.json();
      expect(file).toMatchObject({
        sourceUrl: url, name: 'Remote Maps', originalFilename: 'Remote Maps.zip', os: 'any',
        notForDistribution: true, size: bytes.length, sha1,
      });
      expect(upstreamRequests).toEqual([
        { url, host: '1.1.1.1', proxy: false },
        { url: 'https://1.0.0.1/files/download', host: '1.0.0.1', proxy: false },
      ]);
      const publicList = await (await fetch(`${endpoint}?search=Remote%20Maps`)).json();
      expect(publicList.items).toEqual([]);
      expect(publicList.meta.total).toBe(0);
      const adminList = await (await fetch(`${endpoint}?search=Remote%20Maps`, { headers: { Cookie: admin } })).json();
      expect(adminList.items[0]).toMatchObject({ id: file.id, notForDistribution: true });
      expect(adminList.items[0]).not.toHaveProperty('sourceUrl');
      const download = await fetch(`${origin}${file.downloadUrl}`);
      expect(download.status).toBe(200);
      expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
      const detail = await fetch(`${endpoint}/${file.id}`, { headers: { Cookie: admin } });
      expect(await detail.json()).toMatchObject({ sourceUrl: url, notForDistribution: true });

      const headers = { Cookie: admin };
      const patch = await fetch(`${endpoint}/${file.id}`, { method: 'PATCH', headers, body: multipart([['notForDistribution', 'false']], null) });
      expect(patch.status).toBe(200);
      expect(await patch.json()).toMatchObject({ notForDistribution: false, sourceUrl: url });
      expect((await (await fetch(`${endpoint}?search=Remote%20Maps`)).json()).items).toEqual([
        expect.objectContaining({ id: file.id, notForDistribution: false }),
      ]);
      const replacement = await fetch(`${endpoint}/${file.id}`, { method: 'PATCH', headers, body: multipart([], bytes) });
      expect(replacement.status).toBe(200);
      expect(await replacement.json()).toMatchObject({ sourceUrl: null, downloadUrl: file.downloadUrl });
    } finally {
      upstream.mockRestore();
    }
  });

  it('lets only admins delete a ZIP, removes attachment links, and preserves in-flight exports', async () => {
    const item = await (await upload(multipart([['name', 'Delete fixture'], ['description', 'Delete test'], ['os', 'any']]))).json();
    const row = db.select().from(libraryFiles).where(eq(libraryFiles.id, item.id)).get()!;
    const stored = libraryFilePath(row.storedFilename)!;
    const game = db.insert(games).values({
      id: crypto.randomUUID(), name: 'Deletion fixture game', type: 'Custom', status: 'Published',
    }).returning().get()!;
    const server = db.insert(servers).values({ name: 'Deletion fixture server', gameId: game.id }).returning().get()!;
    db.insert(gameLibraryFiles).values({ gameId: game.id, libraryFileId: item.id }).run();
    db.insert(serverLibraryFiles).values({ serverId: server.id, libraryFileId: item.id }).run();

    const remove = (cookie?: string) => fetch(`${endpoint}/${item.id}`, {
      method: 'DELETE', headers: cookie ? { Cookie: cookie } : {},
    });
    expect((await remove()).status).toBe(401);
    expect((await remove(user)).status).toBe(403);
    const prepared = await prepareLibraryFiles('game', game.id);
    try {
      expect((await remove(admin)).status).toBe(204);
      expect((await remove(admin)).status).toBe(204);
      expect((await fetch(`${origin}${item.downloadUrl}`)).status).toBe(404);
      expect(db.select().from(libraryFiles).where(eq(libraryFiles.id, item.id)).get()).toBeUndefined();
      expect(db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.libraryFileId, item.id)).all()).toEqual([]);
      expect(db.select().from(serverLibraryFiles).where(eq(serverLibraryFiles.libraryFileId, item.id)).all()).toEqual([]);
      expect(Buffer.from(await Bun.file(stored).arrayBuffer())).toEqual(bytes);
    } finally {
      await prepared.release();
    }
    expect(await Bun.file(stored).exists()).toBe(false);
  });

  it('browses paginated nested ZIP directories publicly without exposing private data', async () => {
    const archive = new AdmZip();
    archive.addFile('maps/blood gulch.map', Buffer.from('map contents'));
    archive.addFile('maps/custom/雪.map', Buffer.from('other map'));
    archive.addFile('empty/', Buffer.alloc(0));
    archive.addFile('README.txt', Buffer.from('example'));
    const zipBytes = archive.toBuffer();
    const uploaded = await upload(multipart([['name', 'Browse fixture'], ['description', 'Sample archive'], ['os', 'any']], zipBytes));
    expect(uploaded.status).toBe(201);
    const file = await uploaded.json();
    const url = `${endpoint}/${file.id}/contents`;
    const before = await snapshot();

    const root = await fetch(`${url}?perPage=2`);
    expect(root.status).toBe(200);
    const data = await root.json();
    expect(data.file).toMatchObject({ id: file.id, name: file.name, downloadUrl: file.downloadUrl });
    expect(data.file).not.toHaveProperty('sourceUrl');
    expect(data.file).not.toHaveProperty('storedFilename');
    expect(data.contents).toMatchObject({
      path: '', items: [{ name: 'empty', kind: 'folder' }, { name: 'maps', kind: 'folder' }],
      meta: { total: 3, totalPages: 2 },
    });
    const second = await (await fetch(`${url}?perPage=2&page=2`)).json();
    expect(second.contents.items).toEqual([{ name: 'README.txt', kind: 'file', size: 7 }]);
    const folder = await (await fetch(`${url}?path=maps`)).json();
    expect(folder.contents.items).toEqual([
      { name: 'custom', kind: 'folder' }, { name: 'blood gulch.map', kind: 'file', size: 12 },
    ]);
    const nested = await (await fetch(`${url}?path=maps%2Fcustom`)).json();
    expect(nested.contents.items).toEqual([{ name: '雪.map', kind: 'file', size: 9 }]);
    const empty = await (await fetch(`${url}?path=empty`)).json();
    expect(empty.contents.items).toEqual([]);
    const missing = await (await fetch(`${url}?path=missing`)).json();
    expect(missing).toMatchObject({ file: { id: file.id }, contents: null });
    expect((await fetch(`${url}?path=maps%2F..`)).status).toBe(400);
    expect((await fetch(`${endpoint}/9007199254740991/contents`)).status).toBe(404);
    expect(await snapshot()).toEqual(before);
  });
}
