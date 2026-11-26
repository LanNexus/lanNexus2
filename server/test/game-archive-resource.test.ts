import { afterAll, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';

// Real HTTP/database imports run in a separate process to avoid other suites' mocks.
if (process.env.GAME_ARCHIVE_RESOURCE_TEST_CHILD !== '1') {
  it('lists uploaded archive games as Custom with intact pagination and stored values', async () => {
    const root = mkdtempSync('/tmp/opencode/game-archive-resource-');
    let stopChild: (() => Promise<void>) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // DB startup discovers migrations under APP_ROOT, not the source directory.
      mkdirSync(path.join(root, 'src', 'db'), { recursive: true });
      symlinkSync(path.join(import.meta.dir, '..', 'src', 'db', 'migrations'), path.join(root, 'src', 'db', 'migrations'));
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: new URL('..', import.meta.url).pathname,
        env: {
          ...process.env, GAME_ARCHIVE_RESOURCE_TEST_CHILD: '1',
          LAN_NEXUS_ROOT: root, DATABASE_PATH: ':memory:', API_PREFIX: '/api/v1',
          NODE_ENV: 'test', LOG_LEVEL: 'error', UDP_DISCOVERY_ENABLED: 'false',
        },
        stdout: 'pipe', stderr: 'pipe',
      });
      stopChild = async () => {
        child.kill();
        await child.exited;
      };
      timer = setTimeout(() => child.kill('SIGKILL'), 25_000);
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally {
      clearTimeout(timer);
      try {
        await stopChild?.();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 30_000);
} else {
  const { createApp } = await import('../src/app');
  const { db } = await import('../src/db/client');
  const { games, users } = await import('../src/db/schema');
  const { createSession } = await import('../src/auth/session');
  const { archiveUrlToPath, ARCHIVE_UPLOAD_DIR } = await import('../src/middleware/upload');
  const { unlink } = await import('node:fs/promises');
  const { default: AdmZip } = await import('adm-zip');
  expect(ARCHIVE_UPLOAD_DIR.startsWith(process.env.LAN_NEXUS_ROOT! + path.sep)).toBe(true);
  const server = createApp().listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP test port');
  const origin = `http://127.0.0.1:${address.port}`;
  let uploadedPath: string | null = null;

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (uploadedPath) await unlink(uploadedPath);
  });

  it('preserves the uploaded ZIP and stored types while serializing every list page', async () => {
    const admin = db.insert(users).values({ email: 'archive-resource@example.test', role: 'admin' }).returning().get()!;
    const headers = { Cookie: `session=${(await createSession(admin.id)).token}` };
    const zip = new AdmZip();
    zip.addFile('readme.txt', Buffer.from('Archive resource regression fixture'));
    const bytes = zip.toBuffer();
    const form = new FormData();
    form.append('archive', new Blob([bytes], { type: 'application/zip' }), 'fixture.zip');
    const upload = await fetch(`${origin}/api/v1/games/upload-archive`, { method: 'POST', headers, body: form });
    expect(upload.status).toBe(201);
    const { archive } = await upload.json();
    uploadedPath = archiveUrlToPath(archive);
    expect(uploadedPath).not.toBeNull();
    const downloaded = await fetch(`${origin}${archive}`);
    expect(downloaded.status).toBe(200);
    expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(bytes);

    const rows = ['custom', 'archive', 'Other'].map((type, index) => ({
      id: crypto.randomUUID(), name: `Archive fixture ${index}`, type, archive,
      status: 'Published', gamedigType: 'valve', play: 'await run(executable);',
    }));
    db.insert(games).values(rows).run();
    const listed = [];
    for (const page of [1, 2]) {
      const response = await fetch(`${origin}/api/v1/games?page=${page}&perPage=2`);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.meta).toEqual({ page, perPage: 2, total: 3, totalPages: 2 });
      expect(body.items).toHaveLength(page === 1 ? 2 : 1);
      listed.push(...body.items);
    }
    expect(listed.map((item) => item.id).sort()).toEqual(rows.map((row) => row.id).sort());
    for (const item of listed) {
      expect(item).toMatchObject({ type: 'Custom', storedType: rows.find((row) => row.id === item.id)!.type, archive, gamedigType: 'valve', play: 'await run(executable);' });
      expect(item).not.toHaveProperty('archives');
    }
    const stored = db.select().from(games).all();
    for (const row of rows) expect(stored.find((item) => item.id === row.id)).toMatchObject(row);
  });
}
