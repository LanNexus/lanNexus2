import { expect, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import AdmZip from 'adm-zip';

if (process.env.PINNED_IMPORT_TEST_CHILD !== '1') {
  it('imports pinned repository revisions in an isolated application root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pinned-import-test-'));
    try {
      await mkdir(join(root, 'src', 'db'), { recursive: true });
      await symlink(fileURLToPath(new URL('../src/db/migrations', import.meta.url)), join(root, 'src', 'db', 'migrations'), 'dir');
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        env: { ...process.env, PINNED_IMPORT_TEST_CHILD: '1', LAN_NEXUS_ROOT: root, DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', REPO_SSRF_DENY_PRIVATE: 'false' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);
} else {
  it('pins both kinds, rejects mismatches and stale revisions, and supports legacy repos', async () => {
    const { db } = await import('../src/db/client');
    const { sql } = await import('drizzle-orm');
    const { repos, games, servers, gameLibraryFiles, serverLibraryFiles } = await import('../src/db/schema');
    const { importGameFromRepo } = await import('../src/modules/repos/importer/importer.service');
    const { importServerFromRepo } = await import('../src/modules/repos/importer/servers.importer');
    const generation = 'c0c6d9ab-737b-420e-b7f2-4aeb9ce77b34';
    const attachmentZip = new AdmZip();
    attachmentZip.addFile('readme.txt', Buffer.from('attachment'));
    const attachment = attachmentZip.toBuffer();
    const entry = 'library-files/11111111-1111-4111-8111-111111111111.zip';
    const libraryFiles = { version: 1, items: [{ path: entry, name: 'Tools', description: 'Tools', os: 'any', originalFilename: 'tools.zip', size: attachment.length }] };
    const manifests = {
      games: { id: 'game', name: 'Pinned Game', type: 'archive', libraryFiles },
      servers: { id: 7, name: 'Pinned Server', game_name: 'Pinned Game', libraryFiles },
    };
    function archive(kind: 'games' | 'servers') {
      const zip = new AdmZip();
      zip.addFile(kind === 'games' ? 'manifest.json' : 'game-server.json', Buffer.from(JSON.stringify(manifests[kind])));
      zip.addFile(entry, attachment);
      return zip.toBuffer();
    }
    const archives = { games: archive('games'), servers: archive('servers') };
    const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
    let behavior = 'ok';
    let latest = 2;
    let downloadStarted: (() => void) | undefined;
    const requests: string[] = [];
    const remote = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
      const url = new URL(request.url);
      requests.push(url.pathname);
      expect(request.headers.has('authorization')).toBe(false);
      const kind = url.pathname.startsWith('/games/') ? 'games' : 'servers';
      const zip = archives[kind];
      if (url.pathname.endsWith('/versions')) {
        if (behavior === 'legacy') return new Response(null, { status: 404 });
        if (behavior === 'list-error') return new Response(null, { status: 503 });
        return Response.json({ items: [{ generation, revision: latest, sha256: behavior === 'digest' ? '0'.repeat(64) : digest(zip), size: zip.length + (behavior === 'short' ? 1 : behavior === 'long' ? -1 : 0), createdAt: '2026-12-06T00:00:00.000Z' }], nextBefore: null });
      }
      if (url.pathname.endsWith('/manifest')) {
        if (behavior === 'stale-manifest') return new Response(null, { status: 404 });
        return Response.json(behavior === 'manifest' ? { ...manifests[kind], name: 'Changed' } : manifests[kind]);
      }
      if (url.pathname.endsWith('/download')) {
        if (behavior === 'stale-download') return new Response(null, { status: 404 });
        if (behavior === 'cancel') return new Response(new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(zip.subarray(0, 4)); downloadStarted?.(); },
        }));
        latest = 3;
        return new Response(new Uint8Array(zip));
      }
      return new Response(null, { status: 404 });
    } });
    try {
      const repo = db.insert(repos).values({ name: 'Test', baseUrl: remote.url.origin, authToken: 'secret' }).returning().get()!;
      const invoke = (kind: 'games' | 'servers') => kind === 'games' ? importGameFromRepo(repo.id, 'game') : importServerFromRepo(repo.id, '7');
      const root = process.env.LAN_NEXUS_ROOT!;
      async function files(directory: string): Promise<string[]> {
        return (await readdir(directory, { recursive: true }).catch(() => [] as string[])).map(String).sort();
      }
      async function tempDirectories() {
        return (await readdir(tmpdir())).filter(name => name.startsWith('lannexus-import-')).sort();
      }
      for (const kind of ['games', 'servers'] as const) {
        latest = 2;
        behavior = 'ok';
        requests.length = 0;
        await invoke(kind);
        const row = kind === 'games' ? db.select().from(games).all().at(-1)! : db.select().from(servers).all().at(-1)!;
        expect(row).toMatchObject({ sourceRepoGeneration: generation, sourceRevision: 2, sourceRevisionDigest: digest(archives[kind]) });
        expect(kind === 'games' ? db.select().from(gameLibraryFiles).all() : db.select().from(serverLibraryFiles).all()).toHaveLength(1);
        expect(latest).toBe(3);
        expect(requests).toEqual([`/${kind}/${kind === 'games' ? 'game' : '7'}/versions`, `/${kind}/${kind === 'games' ? 'game' : '7'}/versions/${generation}/2/manifest`, `/${kind}/${kind === 'games' ? 'game' : '7'}/versions/${generation}/2/download`]);
        for (const failure of ['digest', 'short', 'long', 'manifest', 'stale-manifest', 'stale-download', 'list-error']) {
          latest = 2;
          behavior = failure;
          requests.length = 0;
          const beforeRows = [db.select().from(games).all().length, db.select().from(servers).all().length];
          const beforeFiles = await files(root);
          const beforeTemp = await tempDirectories();
          await expect(invoke(kind)).rejects.toThrow();
          expect([db.select().from(games).all().length, db.select().from(servers).all().length]).toEqual(beforeRows);
          expect(await files(root)).toEqual(beforeFiles);
          expect(await tempDirectories()).toEqual(beforeTemp);
          expect(requests.some(path => path === `/${kind}/${kind === 'games' ? 'game' : '7'}/download`)).toBe(false);
        }
        behavior = 'ok';
        latest = 2;
        const table = kind === 'games' ? 'game_library_files' : 'server_library_files';
        db.run(sql.raw(`CREATE TRIGGER reject_test_link BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'test rejection'); END`));
        const beforeRows = [db.select().from(games).all().length, db.select().from(servers).all().length];
        const beforeFiles = await files(root);
        try {
          await expect(invoke(kind)).rejects.toThrow();
          expect([db.select().from(games).all().length, db.select().from(servers).all().length]).toEqual(beforeRows);
          expect(await files(root)).toEqual(beforeFiles);
        } finally {
          db.run(sql.raw('DROP TRIGGER reject_test_link'));
        }
        behavior = 'cancel';
        latest = 2;
        const beforeTemp = await tempDirectories();
        const abort = new AbortController();
        const started = new Promise<void>(resolve => { downloadStarted = resolve; });
        const pending = kind === 'games' ? importGameFromRepo(repo.id, 'game', abort.signal) : importServerFromRepo(repo.id, '7', abort.signal);
        await started;
        abort.abort();
        await expect(pending).rejects.toThrow();
        expect(await tempDirectories()).toEqual(beforeTemp);
        expect([db.select().from(games).all().length, db.select().from(servers).all().length]).toEqual(beforeRows);
        downloadStarted = undefined;
        behavior = 'legacy';
        await invoke(kind);
        const legacy = kind === 'games' ? db.select().from(games).all().at(-1)! : db.select().from(servers).all().at(-1)!;
        expect(legacy).toMatchObject({ sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null });
      }
    } finally {
      remote.stop(true);
    }
  }, 20000);
}