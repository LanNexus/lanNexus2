import { expect, it, spyOn } from 'bun:test';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';

// Timer settings are frozen on import. Each policy gets its own root, database and process.
const policy = process.env.GAME_IMPORT_DEADLINE_CHILD;
if (!policy) {
  for (const mode of ['repository-longer', 'repository-shorter']) {
    it(`game import respects the owning deadline when ${mode}`, async () => {
      const root = await filesystem.mkdtemp('/tmp/opencode/game-import-deadline-');
      try {
        await filesystem.mkdir(path.join(root, 'src/db'), { recursive: true });
        await filesystem.symlink(new URL('../src/db/migrations', import.meta.url).pathname, path.join(root, 'src/db/migrations'));
        const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
          cwd: new URL('..', import.meta.url).pathname,
          env: { ...process.env, GAME_IMPORT_DEADLINE_CHILD: mode, LAN_NEXUS_ROOT: root,
            DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error',
            // Validated transfer timers have a 1,000 ms minimum.
            HTTP_TRANSFER_TIMEOUT_MS: mode === 'repository-longer' ? '1000' : '6000',
            REPO_IMPORT_TIMEOUT_MS: mode === 'repository-longer' ? '6000' : '1000',
            REPO_SSRF_DENY_PRIVATE: 'false', REPO_IMPORT_MAX_BYTES: '65536',
            REPO_IMPORT_MAX_ENTRY_BYTES: '32768', REPO_IMPORT_MAX_TOTAL_BYTES: '65536' },
          stdout: 'pipe', stderr: 'pipe',
        });
        const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
        try {
          const [stdout, stderr, exitCode] = await Promise.all([
            new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
          ]);
          expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
        } finally {
          clearTimeout(timer);
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          await child.exited;
        }
      } finally { await filesystem.rm(root, { recursive: true, force: true }); }
    }, 30_000);
  }
} else {
  const { default: AdmZip } = await import('adm-zip');
  const { db } = await import('../src/db/client');
  const { games, libraryFiles, gameLibraryFiles, repos } = await import('../src/db/schema');
  const { LIBRARY_FILES_DIR } = await import('../src/modules/library-files/library-files.upload');
  const { importGameFromPath } = await import('../src/modules/games/games.import');
  const { importGameFromRepo } = await import('../src/modules/repos/importer/importer.service');
  const { acquireTransferLease } = await import('../src/shared/utils/transfer-admission');
  const root = process.env.LAN_NEXUS_ROOT!;
  await filesystem.mkdir(LIBRARY_FILES_DIR, { recursive: true });
  const nested = new AdmZip(); nested.addFile('readme.txt', Buffer.from('deadline attachment bytes'));
  const bytes = nested.toBuffer();
  const entry = 'library-files/12345678-1234-4234-8234-123456789abc.zip';
  const manifest = { id: 'deadline-source', name: 'Deadline game', type: 'Custom', libraryFiles: { version: 1, items: [
    { path: entry, name: 'Tools', description: 'Deadline test tools', os: 'any', originalFilename: 'tools.zip', size: bytes.length },
  ] } };
  const outer = new AdmZip(); outer.addFile('manifest.json', Buffer.from(JSON.stringify(manifest))); outer.addFile(entry, bytes);
  const outerBytes = outer.toBuffer();
  const file = path.join(root, 'source.zip'); await Bun.write(file, outerBytes);
  const remote = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    if (new URL(request.url).pathname.endsWith('/versions')) return new Response(null, { status: 404 });
    return request.url.endsWith('/manifest') ? Response.json(manifest) : new Response(outerBytes);
  } });
  const repo = db.insert(repos).values({ name: 'Deadline fixture', baseUrl: remote.url.origin }).returning().get()!;
  function rows() {
    return { games: db.select().from(games).all(), files: db.select().from(libraryFiles).all(), links: db.select().from(gameLibraryFiles).all() };
  }
  const disk = async () => (await filesystem.readdir(LIBRARY_FILES_DIR)).sort();

  // Hold only the external filesystem read used by real attachment validation.
  // Extraction, ZIP parsing, manifest agreement, transactions and cleanup remain real.
  async function heldValidation<T>(operation: () => Promise<T>, whileHeld: () => Promise<void>) {
    let enter!: () => void; let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const originalOpen = filesystem.open;
    const opening = spyOn(filesystem, 'open').mockImplementation(async (...args: Parameters<typeof filesystem.open>) => {
      if (String(args[0]).startsWith(LIBRARY_FILES_DIR + path.sep) && args[1] === 'r') { enter(); await gate; }
      return originalOpen(...args);
    });
    const result = operation().then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
    try {
      await entered;
      await whileHeld();
      release();
      return await result;
    } finally {
      release();
      await result;
      opening.mockRestore();
    }
  }

  it('uses repository deadlines throughout validation, not a new HTTP deadline inside the importer', async () => {
    try {
      const before = rows(); const files = await disk();
      const result = await heldValidation(() => importGameFromRepo(repo.id, manifest.id), () => Bun.sleep(1300));
      if (policy === 'repository-longer') {
        expect(result.error).toBeUndefined();
        expect(result.value).toMatchObject({ name: manifest.name, sourceRepoId: repo.id, sourceGameId: manifest.id });
        const after = rows(); expect(after.games).toHaveLength(before.games.length + 1);
        expect(after.files).toHaveLength(before.files.length + 1); expect(after.links).toHaveLength(before.links.length + 1);
        const stored = after.files[0]!;
        expect(Buffer.from(await Bun.file(path.join(LIBRARY_FILES_DIR, stored.storedFilename)).arrayBuffer())).toEqual(bytes);
      } else {
        expect(result.error).toBeDefined(); expect(result.value).toBeUndefined();
        expect(result.error.name).toBe('TimeoutError');
        expect(rows()).toEqual(before); expect(await disk()).toEqual(files);
      }
      expect(Buffer.from(await Bun.file(file).arrayBuffer())).toEqual(outerBytes);
      // Both admission slots are available after success or cancellation.
      const first = acquireTransferLease();
      try { const second = acquireTransferLease(); second.release(); }
      finally { first.release(); }
    } finally { remote.stop(true); }
  }, 10_000);

  if (policy === 'repository-longer') {
    it('falls back to the HTTP deadline without an external signal and preserves explicit caller cancellation', async () => {
      const before = rows(); const files = await disk();
      const timedOut = await heldValidation(() => importGameFromPath(file), () => Bun.sleep(1300));
      expect(timedOut.error).toBeDefined(); expect(timedOut.value).toBeUndefined();
      expect(timedOut.error.name).toBe('TimeoutError');
      expect(rows()).toEqual(before); expect(await disk()).toEqual(files);
      const controller = new AbortController();
      const cancelled = await heldValidation(() => importGameFromPath(file, { signal: controller.signal }), async () => {
        controller.abort(new Error('Explicit caller cancellation'));
      });
      expect(cancelled.error).toBeDefined(); expect(cancelled.value).toBeUndefined();
      expect(cancelled.error.message).toBe('Explicit caller cancellation');
      expect(rows()).toEqual(before); expect(await disk()).toEqual(files);
      expect(Buffer.from(await Bun.file(file).arrayBuffer())).toEqual(outerBytes);
      const first = acquireTransferLease();
      try { const second = acquireTransferLease(); second.release(); }
      finally { first.release(); }
    }, 10_000);
  }
}
