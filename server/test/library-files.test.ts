import { afterAll, expect, it } from 'bun:test';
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
          ARCHIVE_UPLOAD_MAX_BYTES: '1', SERVER_IMPORT_MAX_BYTES: '1' },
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
  const { libraryFiles, users } = await import('../src/db/schema');
  const { createSession } = await import('../src/auth/session');
  const { acquireTransfer } = await import('../src/shared/utils/transfer-admission');
  const { eq } = await import('drizzle-orm');
  const app = express();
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
    expect(item).toMatchObject({ name: 'Tools 100%_', description: 'Useful downloads', os: 'linux', size: bytes.length, originalFilename: 'Tools.ZIP' });
    expect(item.createdAt).toEqual(expect.any(String));
    expect(item.downloadUrl).toBe(`/api/v1/library-files/${item.id}/download`);
    expect(item).not.toHaveProperty('storedFilename');
    expect(item).not.toHaveProperty('path');
    const row = db.select().from(libraryFiles).where(eq(libraryFiles.id, item.id)).get()!;
    const stored = path.join(LIBRARY_FILES_DIR, row.storedFilename);
    expect(Buffer.from(await Bun.file(stored).arrayBuffer())).toEqual(bytes);
    if (process.platform !== 'win32') expect((await stat(stored)).mode & 0o777).toBe(0o600);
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
}
