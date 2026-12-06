import { afterAll, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import path from 'node:path';

// All production imports happen in a child with a private root and migrated in-memory DB.
if (process.env.LIBRARY_TRANSFERS_CHILD === 'pure') {
  it('bundle schema import is filesystem-pure and the export planner stays database-free without further writes', async () => {
    const root = process.env.LAN_NEXUS_ROOT!;
    const before = (await readdir(root, { recursive: true })).sort();
    const mask = process.umask();
    const { libraryFilesBundleSchema } = await import('../src/modules/library-files/library-files.bundle');
    expect(libraryFilesBundleSchema.parse({ version: 1, items: [] })).toEqual({ version: 1, items: [] });
    expect((await readdir(root, { recursive: true })).sort()).toEqual(before);
    expect(process.umask()).toBe(mask);
    const { exportGame } = await import('../src/modules/games/games.export');
    // Existing artwork/upload imports initialize directories; the planner itself must not write.
    const afterExportImport = (await readdir(root, { recursive: true })).sort();
    expect(process.umask()).toBe(mask);
    // The planner consumes already loaded data; it must not load the DB for an empty bundle.
    const plan = exportGame({ id: 'pure-game', name: 'Pure', type: 'Custom' } as Parameters<typeof exportGame>[0]);
    expect(plan.entries.map(entry => entry.name)).toEqual(['manifest.json']);
    expect(process.umask()).toBe(mask);
    expect((await readdir(root, { recursive: true })).sort()).toEqual(afterExportImport);
  });
} else if (process.env.LIBRARY_TRANSFERS_CHILD !== '1') {
  it('keeps bundle schema filesystem-pure and export planning database-free', async () => {
    const root = await mkdtemp('/tmp/opencode/library-pure-import-');
    try {
      const blocker = path.join(root, 'not-a-directory'); await Bun.write(blocker, 'block DB initialization');
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: new URL('..', import.meta.url).pathname,
        env: { ...process.env, LIBRARY_TRANSFERS_CHILD: 'pure', LAN_NEXUS_ROOT: root,
          DATABASE_PATH: path.join(blocker, 'blocked.sqlite'), NODE_ENV: 'test', LOG_LEVEL: 'error' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
      try {
        const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await child.exited;
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 30_000);
  it('round-trips library attachments through isolated game/server transfers', async () => {
    const root = await mkdtemp('/tmp/opencode/library-transfers-');
    try {
      await mkdir(path.join(root, 'src/db'), { recursive: true });
      await symlink(new URL('../src/db/migrations', import.meta.url).pathname, path.join(root, 'src/db/migrations'));
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        cwd: new URL('..', import.meta.url).pathname,
        env: { ...process.env, LIBRARY_TRANSFERS_CHILD: '1', LAN_NEXUS_ROOT: root,
          DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', API_PREFIX: '/api/v1',
          REPO_SSRF_DENY_PRIVATE: 'false', ARCHIVE_UPLOAD_MAX_BYTES: '64', REPO_IMPORT_MAX_BYTES: '65536',
          SERVER_IMPORT_MAX_BYTES: '65536', REPO_UPLOAD_MAX_BYTES: '65536',
          REPO_IMPORT_MAX_ENTRY_BYTES: '32768', REPO_IMPORT_MAX_TOTAL_BYTES: '65536', REPO_IMPORT_MAX_ENTRIES: '20' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 45_000);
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
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60_000);
} else {
  const { default: AdmZip } = await import('adm-zip');
  const { default: express } = await import('express');
  const { db } = await import('../src/db/client');
  const { games, servers, libraryFiles, gameLibraryFiles, serverLibraryFiles, repos, users } = await import('../src/db/schema');
  const { eq, sql } = await import('drizzle-orm');
  const { LIBRARY_FILES_DIR } = await import('../src/modules/library-files/library-files.upload');
  const { prepareLibraryFiles, libraryFilesBundleSchema, assertLibraryFilesMatch } = await import('../src/modules/library-files/library-files.bundle');
  const { withPreparedGameExport } = await import('../src/modules/games/games.export');
  const { exportServer, importServerFromPath } = await import('../src/modules/servers/servers.export');
  const { importGameFromPath } = await import('../src/modules/games/games.import');
  const { importGameFromRepo } = await import('../src/modules/repos/importer/importer.service');
  const { importServerFromRepo } = await import('../src/modules/repos/importer/servers.importer');
  const { extractRepoZip } = await import('../src/modules/repos/importer/zip-extract');
  const { writeZip, zipPlanBytes } = await import('../src/shared/utils/zip-export');
  const { readZip } = await import('../src/shared/utils/zip-reader');
  const { gamesRouter } = await import('../src/modules/games/games.routes');
  const { serversRouter } = await import('../src/modules/servers/servers.routes');
  const { errorHandler } = await import('../src/middleware/error');
  const { createSession } = await import('../src/auth/session');
  const root = process.env.LAN_NEXUS_ROOT!;
  await mkdir(LIBRARY_FILES_DIR, { recursive: true });
  const nested = new AdmZip();
  nested.addFile('tools/readme.txt', Buffer.from('portable attachment bytes\n'.repeat(8)));
  const bytes = nested.toBuffer();
  const source = db.insert(games).values({ id: crypto.randomUUID(), name: 'Portable game', type: 'Custom', platform: 'steam', status: 'Published' }).returning().get()!;
  const host = db.insert(servers).values({ gameId: source.id, name: 'Portable server', status: 'running', pid: 123, isInstalled: true }).returning().get()!;
  const storedFilename = `${crypto.randomUUID()}.zip`;
  const sourcePath = path.join(LIBRARY_FILES_DIR, storedFilename);
  await Bun.write(sourcePath, bytes);
  const attachment = db.insert(libraryFiles).values({ name: 'Tools', description: 'Portable tools', os: 'linux', originalFilename: 'Tools.ZIP', storedFilename, size: bytes.length }).returning().get()!;
  db.insert(gameLibraryFiles).values({ gameId: source.id, libraryFileId: attachment.id }).run();
  db.insert(serverLibraryFiles).values({ serverId: host.id, libraryFileId: attachment.id }).run();
  const portablePath = 'library-files/12345678-1234-4234-8234-123456789abc.zip';
  const item = { path: portablePath, name: 'Tools', description: 'Portable tools', os: 'linux' as const, originalFilename: 'Tools.ZIP', size: bytes.length };
  const bundle = { version: 1 as const, items: [item] };
  const gameManifest = { id: source.id, name: source.name, type: source.type, platform: 'steam', libraryFiles: bundle };
  const serverManifest = { id: host.id, name: host.name, gameId: source.id, status: 'running', pid: 123, isInstalled: true, libraryFiles: bundle };
  type Kind = 'game' | 'server';
  const metadataName = (kind: Kind) => kind === 'game' ? 'manifest.json' : 'game-server.json';
  const manifestFor = (kind: Kind) => kind === 'game' ? gameManifest : serverManifest;
  async function outer(kind: Kind, manifest: unknown = manifestFor(kind), entries: Array<[string, Buffer]> = [[portablePath, bytes]]) {
    const zip = new AdmZip();
    zip.addFile(metadataName(kind), Buffer.from(JSON.stringify(manifest)));
    for (const [name, data] of entries) zip.addFile(name, data);
    const file = path.join(root, `${crypto.randomUUID()}.zip`);
    await Bun.write(file, zip.toBuffer());
    return file;
  }
  const importFile = (kind: Kind, file: string) => kind === 'game' ? importGameFromPath(file) : importServerFromPath(file);
  function snapshot() {
    return { games: db.select().from(games).all(), servers: db.select().from(servers).all(),
      files: db.select().from(libraryFiles).all(), gameLinks: db.select().from(gameLibraryFiles).all(), serverLinks: db.select().from(serverLibraryFiles).all() };
  }
  async function disk() { return (await readdir(LIBRARY_FILES_DIR)).sort(); }
  async function rejectClean(kind: Kind, file: string) {
    const before = snapshot(); const files = await disk();
    await expect(importFile(kind, file)).rejects.toThrow();
    expect(snapshot()).toEqual(before);
    expect(await disk()).toEqual(files);
    expect(await Bun.file(file).exists()).toBe(true);
  }
  async function restored(kind: Kind, id: string | number) {
    const links = kind === 'game'
      ? db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, String(id))).all()
      : db.select().from(serverLibraryFiles).where(eq(serverLibraryFiles.serverId, Number(id))).all();
    expect(links).toHaveLength(1);
    const row = db.select().from(libraryFiles).where(eq(libraryFiles.id, links[0]!.libraryFileId)).get()!;
    expect(row.id).toBe(attachment.id);
    expect(row.storedFilename).toBe(storedFilename);
    expect(row).toMatchObject({ name: item.name, description: item.description, os: item.os, originalFilename: item.originalFilename, size: bytes.length });
    expect(row.sha1).toBe(createHash('sha1').update(bytes).digest('hex'));
    expect(Buffer.from(await Bun.file(path.join(LIBRARY_FILES_DIR, row.storedFilename)).arrayBuffer())).toEqual(bytes);
    return row;
  }

  for (const kind of ['game', 'server'] as const) {
    it(`${kind} extraction collisions never take ownership of or delete existing library bytes`, async () => {
      const file = await outer(kind); const before = snapshot(); const files = await disk();
      const random = spyOn(crypto, 'randomUUID').mockReturnValue(storedFilename.slice(0, -4) as ReturnType<typeof crypto.randomUUID>);
      try { await expect(importFile(kind, file)).rejects.toThrow(); }
      finally { random.mockRestore(); }
      expect(snapshot()).toEqual(before); expect(await disk()).toEqual(files);
      expect(Buffer.from(await Bun.file(sourcePath).arrayBuffer())).toEqual(bytes);
    });

    it(`${kind} permits only an empty reserved root directory, never nested reserved directories`, async () => {
      for (const libraryFiles of [undefined, { version: 1, items: [] }]) {
        const manifest = { ...manifestFor(kind), libraryFiles };
        await importFile(kind, await outer(kind, manifest, [['library-files/', Buffer.alloc(0)]]));
        for (const name of ['library-files/nested/', portablePath + '/']) {
          await rejectClean(kind, await outer(kind, manifest, [[name, Buffer.alloc(0)]]));
        }
        // Some ZIP writers suppress directory payloads; set the directory bit on a data-bearing record.
        const valid = Buffer.from(await Bun.file(await outer(kind, manifest, [['library-filesX', Buffer.from('not empty')]])).arrayBuffer());
        const nonemptyRoot = mutateCentral(valid, (b, o, name) => {
          if (name === 'library-filesX') b.write('library-files/', o + 46);
        });
        const file = path.join(root, `${crypto.randomUUID()}.zip`); await Bun.write(file, nonemptyRoot);
        await rejectClean(kind, file);
      }
    });

    it(`${kind} exports linked bytes as file-backed entries with portable metadata, not source IDs or URLs`, async () => {
      const check = async (plan: Parameters<typeof writeZip>[0]) => {
        const entry = plan.entries.find(e => e.name.startsWith('library-files/'))!;
        expect(entry).toEqual({ name: expect.stringMatching(/^library-files\/[0-9a-f-]{36}\.zip$/), path: sourcePath, expectedSize: bytes.length });
        expect(bytes.length).toBeGreaterThan(64); // Attachments are not raw game archives.
        expect(zipPlanBytes(plan)).toBeGreaterThan(bytes.length);
        const file = path.join(root, `${crypto.randomUUID()}.zip`);
        await writeZip(plan, createWriteStream(file));
        const zip = new AdmZip(file);
        const metadata = JSON.parse(zip.readAsText(metadataName(kind)));
        expect(metadata.libraryFiles).toEqual({ version: 1, items: [{ ...item, path: entry.name }] });
        expect(zip.readFile(entry.name)).toEqual(bytes);
        expect(zip.getEntries().filter(e => e.entryName.startsWith('library-files/'))).toHaveLength(1);
        expect(JSON.stringify(metadata.libraryFiles)).not.toContain(storedFilename);
        const copy = await importFile(kind, file);
        await restored(kind, copy.id);
      };
      if (kind === 'game') await withPreparedGameExport(source, check);
      else await check(exportServer(host, source, [], await prepareLibraryFiles('server', host.id)));
    });

    it(`${kind} repeated imports share library rows and bytes without changing source files`, async () => {
      const file = await outer(kind);
      const before = Buffer.from(await Bun.file(file).arrayBuffer());
      const beforeFiles = await disk();
      const beforeCount = db.select().from(libraryFiles).all().length;
      const first = await importFile(kind, file); const second = await importFile(kind, file);
      expect(first.id).not.toBe(second.id);
      const a = await restored(kind, first.id); const b = await restored(kind, second.id);
      expect(a.id).toBe(b.id); expect(a.storedFilename).toBe(b.storedFilename);
      expect(await disk()).toEqual(beforeFiles);
      expect(db.select().from(libraryFiles).all()).toHaveLength(beforeCount);
      expect(Buffer.from(await Bun.file(file).arrayBuffer())).toEqual(before);
      expect(Buffer.from(await Bun.file(sourcePath).arrayBuffer())).toEqual(bytes);
      if (kind === 'server') expect(first).toMatchObject({ status: 'stopped', pid: null, isInstalled: false, installStatus: 'idle', agentId: null });
      else expect(first).toMatchObject({ platform: 'steam', sourceRepoId: null, sourceGameId: null });
    });

    it(`${kind} accepts legacy missing and explicit empty attachment extensions`, async () => {
      for (const libraryFiles of [undefined, { version: 1, items: [] }]) {
        const count = db.select().from(libraryFilesTable()).all().length;
        await importFile(kind, await outer(kind, { ...manifestFor(kind), libraryFiles }, []));
        expect(db.select().from(libraryFilesTable()).all()).toHaveLength(count);
      }
    });

    it(`${kind} rejects malformed metadata, mismatched entries and invalid nested ZIPs without rows or orphaned bytes`, async () => {
      const invalidBundles = [
        { ...bundle, version: 2 }, { ...bundle, items: Array(257).fill(item) },
        { ...bundle, items: [item, item] },
        ...[{ path: '../escape.zip' }, { path: portablePath.toUpperCase() }, { path: portablePath + '\n' },
          { originalFilename: '../tools.zip' }, { originalFilename: 'C:\\tools.zip' }, { originalFilename: 'tools.txt' },
          { originalFilename: 'bad\n.zip' }, { name: ' ' }, { description: '' }, { os: 'unknown' }, { size: 0 },
          { size: bytes.length + 1 }].map(change => ({ version: 1, items: [{ ...item, ...change }] })),
      ];
      for (const libraryFiles of invalidBundles) await rejectClean(kind, await outer(kind, { ...manifestFor(kind), libraryFiles }));
      await rejectClean(kind, await outer(kind, manifestFor(kind), []));
      await rejectClean(kind, await outer(kind, { ...manifestFor(kind), libraryFiles: undefined }));
      await rejectClean(kind, await outer(kind, manifestFor(kind), [[portablePath, bytes], [`library-files/${crypto.randomUUID()}.zip`, bytes]]));
      const invalid = Buffer.alloc(bytes.length, 65);
      await rejectClean(kind, await outer(kind, manifestFor(kind), [[portablePath, invalid]]));
    });

    it(`${kind} rolls back parent and library inserts and cleans extracted files when SQLite rejects the link`, async () => {
      const table = kind === 'game' ? 'game_library_files' : 'server_library_files';
      db.run(sql.raw(`CREATE TRIGGER fail_attachment BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'test link failure'); END`));
      try { await rejectClean(kind, await outer(kind)); }
      finally { db.run(sql.raw('DROP TRIGGER fail_attachment')); }
    });

    it(`${kind} aborts before commit without leaving attachment files`, async () => {
      const controller = new AbortController(); controller.abort();
      const file = await outer(kind); const before = snapshot(); const files = await disk();
      await expect(kind === 'game' ? importGameFromPath(file, { signal: controller.signal }) : importServerFromPath(file, { signal: controller.signal })).rejects.toThrow();
      expect(snapshot()).toEqual(before); expect(await disk()).toEqual(files);
    });
  }
  function libraryFilesTable() { return libraryFiles; }

  it('keeps existing metadata when identical imported attachments have different names', async () => {
    const changed = { ...item, name: 'Renamed tools', description: 'Different description', originalFilename: 'renamed.zip' };
    const game = await importGameFromPath(await outer('game', { ...gameManifest, libraryFiles: { version: 1, items: [changed] } }));
    await restored('game', game.id);
  });

  it('collapses duplicate bundle entries into one library entry and link', async () => {
    const secondPath = `library-files/${crypto.randomUUID()}.zip`;
    const before = await disk();
    const game = await importGameFromPath(await outer('game', {
      ...gameManifest, libraryFiles: { version: 1, items: [item, { ...item, path: secondPath }] },
    }, [[portablePath, bytes], [secondPath, bytes]]));
    await restored('game', game.id);
    expect(await disk()).toEqual(before);
  });

  it('simultaneous game and server imports without an existing match commit one library file', async () => {
    const zip = new AdmZip(); zip.addFile('unique.txt', Buffer.from('concurrent import bytes'));
    const unique = zip.toBuffer();
    const descriptor = { ...item, size: unique.length, os: 'any' };
    const gameZip = await outer('game', { ...gameManifest, libraryFiles: { version: 1, items: [descriptor] } }, [[portablePath, unique]]);
    const serverZip = await outer('server', { ...serverManifest, libraryFiles: { version: 1, items: [descriptor] } }, [[portablePath, unique]]);
    const before = db.select().from(libraryFiles).all().length;
    const beforeDisk = (await disk()).length;
    const [game, server] = await Promise.all([importGameFromPath(gameZip), importServerFromPath(serverZip)]);
    const gameLink = db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, game.id)).get()!;
    const serverLink = db.select().from(serverLibraryFiles).where(eq(serverLibraryFiles.serverId, server.id)).get()!;
    expect(gameLink.libraryFileId).toBe(serverLink.libraryFileId);
    expect(db.select().from(libraryFiles).all()).toHaveLength(before + 1);
    expect(await disk()).toHaveLength(beforeDisk + 1);
  });

  it('keeps different OS classifications separate and shares subsequent imports within that OS', async () => {
    const manifest = { ...gameManifest, libraryFiles: { version: 1, items: [{ ...item, os: 'macos' }] } };
    const beforeCount = db.select().from(libraryFiles).all().length;
    const beforeDisk = (await disk()).length;
    const first = await importGameFromPath(await outer('game', manifest));
    const second = await importGameFromPath(await outer('game', manifest));
    const firstLink = db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, first.id)).get()!;
    const secondLink = db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, second.id)).get()!;
    expect(firstLink.libraryFileId).not.toBe(attachment.id);
    expect(secondLink.libraryFileId).toBe(firstLink.libraryFileId);
    expect(db.select().from(libraryFiles).all()).toHaveLength(beforeCount + 1);
    expect(await disk()).toHaveLength(beforeDisk + 1);
  });

  it('does not reuse restricted, missing, symlinked or corrupted stored files even with matching checksums', async () => {
    for (const state of ['restricted', 'missing', 'symlink', 'corrupted'] as const) {
      const beforeIds = new Set(db.select().from(libraryFiles).all().map(file => file.id));
      if (state === 'restricted') db.update(libraryFiles).set({ notForDistribution: true }).where(eq(libraryFiles.id, attachment.id)).run();
      else {
        await rm(sourcePath);
        if (state === 'symlink') {
          const target = path.join(root, 'symlink-target.zip'); await Bun.write(target, bytes);
          await symlink(target, sourcePath);
        } else if (state === 'corrupted') await Bun.write(sourcePath, Buffer.alloc(bytes.length, 65));
      }
      try {
        const game = await importGameFromPath(await outer('game'));
        const link = db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, game.id)).get()!;
        expect(link.libraryFileId).not.toBe(attachment.id);
      } finally {
        db.update(libraryFiles).set({ notForDistribution: false }).where(eq(libraryFiles.id, attachment.id)).run();
        await rm(sourcePath, { force: true }); await Bun.write(sourcePath, bytes);
        for (const file of db.select().from(libraryFiles).all()) {
          if (beforeIds.has(file.id)) continue;
          db.delete(libraryFiles).where(eq(libraryFiles.id, file.id)).run();
          await rm(path.join(LIBRARY_FILES_DIR, file.storedFilename), { force: true });
        }
      }
    }
  });

  it('collapses new duplicate entries and does not merge different bytes with the same filename', async () => {
    const zip = new AdmZip(); zip.addFile('new.txt', Buffer.from('new bundle bytes'));
    const unique = zip.toBuffer();
    const secondPath = `library-files/${crypto.randomUUID()}.zip`;
    const descriptor = { ...item, size: unique.length };
    const beforeCount = db.select().from(libraryFiles).all().length;
    const beforeDisk = (await disk()).length;
    const game = await importGameFromPath(await outer('game', {
      ...gameManifest, libraryFiles: { version: 1, items: [descriptor, { ...descriptor, path: secondPath }] },
    }, [[portablePath, unique], [secondPath, unique]]));
    const links = db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, game.id)).all();
    expect(links).toHaveLength(1);
    expect(links[0]!.libraryFileId).not.toBe(attachment.id);
    expect(db.select().from(libraryFiles).all()).toHaveLength(beforeCount + 1);
    expect(await disk()).toHaveLength(beforeDisk + 1);
  });

  it('exclusive extraction reports creation only after open, preserving collisions and owning partial aborts', async () => {
    const file = await outer('game'); let created = false;
    await expect(readZip(file, { maxEntryBytes: 32768, maxTotalBytes: 65536, maxEntries: 20 }, async source => {
      if (source.entry.fileName === portablePath) await source.extract(sourcePath, undefined, () => { created = true; });
    })).rejects.toThrow();
    expect(created).toBe(false);
    expect(Buffer.from(await Bun.file(sourcePath).arrayBuffer())).toEqual(bytes);
    const destination = path.join(LIBRARY_FILES_DIR, `${crypto.randomUUID()}.zip`);
    const owned: string[] = []; const abort = new AbortController();
    try {
      await expect(readZip(file, { maxEntryBytes: 32768, maxTotalBytes: 65536, maxEntries: 20, signal: abort.signal }, async source => {
        if (source.entry.fileName === portablePath) await source.extract(destination, undefined, () => { owned.push(destination); abort.abort(); });
      })).rejects.toThrow();
      expect(owned).toEqual([destination]);
      expect(await Bun.file(destination).exists()).toBe(true);
    } finally { await Promise.all(owned.map(file => rm(file, { force: true }))); }
    expect(await Bun.file(destination).exists()).toBe(false);
  });

  it('attachment comparison is order independent, treats absent as empty, and rejects each descriptor change', () => {
    assertLibraryFilesMatch(undefined, { version: 1, items: [] });
    const other = { ...item, path: `library-files/${crypto.randomUUID()}.zip` };
    assertLibraryFilesMatch({ version: 1, items: [item, other] }, { version: 1, items: [other, item] });
    for (const change of [{ name: 'Changed' }, { description: 'Changed' }, { os: 'any' as const }, { originalFilename: 'other.zip' }, { size: item.size + 1 }, { path: other.path }]) {
      expect(() => assertLibraryFilesMatch(bundle, { version: 1, items: [{ ...item, ...change }] })).toThrow();
    }
    expect(() => assertLibraryFilesMatch(bundle, undefined)).toThrow();
    expect(libraryFilesBundleSchema.safeParse(bundle).success).toBe(true);
    const maximum = { version: 1, items: Array.from({ length: 256 }, () => ({ ...item, path: `library-files/${crypto.randomUUID()}.zip` })) };
    expect(libraryFilesBundleSchema.safeParse(maximum).success).toBe(true);
    expect(libraryFilesBundleSchema.safeParse({ ...maximum, items: [...maximum.items, { ...item, path: `library-files/${crypto.randomUUID()}.zip` }] }).success).toBe(false);
  });

  it('rejects more than 256 raw descriptors before inspecting any item properties', () => {
    let visited = 0;
    const items = Array.from({ length: 257 }, () => Object.defineProperty({ ...item }, 'path', {
      enumerable: true,
      get() { visited++; throw new Error('Oversized attachment arrays must fail before item parsing'); },
    }));
    const result = libraryFilesBundleSchema.safeParse({ version: 1, items });
    expect(result.success).toBe(false);
    expect(visited).toBe(0);
  });

  it('missing, symlinked, directory and resized linked sources fail export rather than silently dropping attachments', async () => {
    for (const mode of ['missing', 'symlink', 'directory', 'resized']) {
      await rm(sourcePath, { force: true, recursive: true });
      if (mode === 'directory') await mkdir(sourcePath);
      if (mode === 'resized') await Bun.write(sourcePath, Buffer.concat([bytes, Buffer.from('x')]));
      if (mode === 'symlink') { const target = path.join(root, 'symlink-target.zip'); await Bun.write(target, bytes); await symlink(target, sourcePath); }
      try {
        await expect(withPreparedGameExport(source, async () => { throw new Error('must not consume'); })).rejects.toThrow(/source/i);
        await expect(prepareLibraryFiles('server', host.id)).rejects.toThrow(/source/i);
      } finally { await rm(sourcePath, { force: true, recursive: true }); await Bun.write(sourcePath, bytes); }
    }
    const prepared = await prepareLibraryFiles('game', source.id);
    await Bun.write(sourcePath, Buffer.concat([bytes, Buffer.from('x')]));
    try { expect(() => zipPlanBytes({ filename: 'changed.zip', entries: prepared.entries })).toThrow(/changed size/); }
    finally { await Bun.write(sourcePath, bytes); }
  });

  it('enforces tiny selected-entry, total-byte and scanned-record budgets, cleaning partial extraction', async () => {
    const file = await outer('game');
    for (const limits of [{ maxEntryBytes: 64 }, { maxEntryBytes: 32768, maxTotalBytes: bytes.length }, { maxEntryBytes: 32768, maxEntryCount: 1 }]) {
      const before = await disk();
      await expect(extractRepoZip(file, limits)).rejects.toThrow();
      expect(await disk()).toEqual(before);
    }
    const before = await disk();
    await expect(importServerFromPath(await outer('server'), { maxEntryBytes: 32768, maxTotalBytes: bytes.length })).rejects.toThrow();
    expect(await disk()).toEqual(before);
  });

  // Mutate central-directory headers rather than relying on a ZIP writer to permit unsafe entries.
  function mutateCentral(bytes: Buffer, transform: (buffer: Buffer, offset: number, name: string) => void) {
    const result = Buffer.from(bytes);
    for (let i = 0; i < result.length - 46; i++) {
      if (result.readUInt32LE(i) !== 0x02014b50) continue;
      const length = result.readUInt16LE(i + 28);
      transform(result, i, result.subarray(i + 46, i + 46 + length).toString());
      i += 45 + length + result.readUInt16LE(i + 30) + result.readUInt16LE(i + 32);
    }
    return result;
  }

  it('rejects central-directory type mismatches and strong encryption before visiting even ignored entries', async () => {
    const cases = [
      { label: 'Unix directory without trailing slash', name: 'ignored.txt', attributes: (0x41ed << 16) >>> 0, flags: 0 },
      { label: 'DOS directory without trailing slash and without Unix mode', name: 'ignored.txt', attributes: 0x10, flags: 0 },
      { label: 'Unix regular file with trailing slash', name: 'ignored/', attributes: (0x81a4 << 16) >>> 0, flags: 0 },
      { label: 'strong encryption without ordinary encryption bit', name: 'ignored.txt', attributes: 0, flags: 0x40 },
    ];
    for (const attack of cases) {
      const zip = new AdmZip(); zip.addFile(attack.name, Buffer.alloc(0));
      const malicious = mutateCentral(zip.toBuffer(), (buffer, offset) => {
        buffer.writeUInt32LE(attack.attributes, offset + 38);
        buffer.writeUInt16LE(attack.flags, offset + 8);
      });
      const file = path.join(root, `${crypto.randomUUID()}.zip`); await Bun.write(file, malicious);
      const visited: string[] = [];
      await expect(readZip(file, { maxEntryBytes: 32768, maxTotalBytes: 65536, maxEntries: 20 }, async source => {
        visited.push(source.entry.fileName);
      })).rejects.toThrow();
      expect({ attack: attack.label, visited }).toEqual({ attack: attack.label, visited: [] });
    }
  });

  it('accepts legitimate mode-zero file/directory records and forced ZIP64 exports', async () => {
    const zip = new AdmZip();
    zip.addFile('ignored/', Buffer.alloc(0)); zip.addFile('ignored/readme.txt', Buffer.from('mode-zero bytes'));
    const modeZero = mutateCentral(zip.toBuffer(), (buffer, offset) => buffer.writeUInt32LE(0, offset + 38));
    const file = path.join(root, `${crypto.randomUUID()}.zip`); await Bun.write(file, modeZero);
    const names: string[] = [];
    const result = await readZip(file, { maxEntryBytes: 32768, maxTotalBytes: 65536, maxEntries: 20 }, async source => {
      names.push(source.entry.fileName);
      expect((await source.readSmall(32768)).toString()).toBe(source.entry.fileName.endsWith('/') ? '' : 'mode-zero bytes');
    });
    expect(names.sort()).toEqual(['ignored/', 'ignored/readme.txt']);
    expect(result.totalBytes).toBe(Buffer.byteLength('mode-zero bytes'));
    const zip64 = path.join(root, `${crypto.randomUUID()}.zip`);
    await writeZip({ filename: 'zip64.zip', entries: [{ name: 'opaque.zip', path: sourcePath, expectedSize: bytes.length }] }, createWriteStream(zip64));
    expect(Buffer.from(await Bun.file(zip64).arrayBuffer()).includes(Buffer.from([0x50, 0x4b, 0x06, 0x06]))).toBe(true);
    const contents: Buffer[] = [];
    await readZip(zip64, { maxEntryBytes: 32768, maxTotalBytes: 65536, maxEntries: 20 }, async source => {
      expect(source.entry.fileName).toBe('opaque.zip'); contents.push(await source.readSmall(32768));
    });
    expect(contents).toEqual([bytes]);
  });

  for (const kind of ['game', 'server'] as const) {
    it(`${kind} rejects a DOS-directory attachment masquerading as a regular ZIP without changing rows or stored bytes`, async () => {
      const valid = Buffer.from(await Bun.file(await outer(kind)).arrayBuffer());
      const malicious = mutateCentral(valid, (buffer, offset, name) => {
        if (name === portablePath) buffer.writeUInt32LE(0x10, offset + 38);
      });
      const file = path.join(root, `${crypto.randomUUID()}.zip`); await Bun.write(file, malicious);
      await rejectClean(kind, file);
      expect(Buffer.from(await Bun.file(sourcePath).arrayBuffer())).toEqual(bytes);
    });

    it(`${kind} rejects encrypted, symlink, traversal and duplicate manifest/attachment records`, async () => {
      const valid = Buffer.from(await Bun.file(await outer(kind)).arrayBuffer());
      const attacks = [
        mutateCentral(valid, (b, o, name) => { if (name === portablePath) b.writeUInt16LE(b.readUInt16LE(o + 8) | 1, o + 8); }),
        mutateCentral(valid, (b, o, name) => { if (name === portablePath) b.writeUInt32LE((0xa1ff << 16) >>> 0, o + 38); }),
        mutateCentral(valid, (b, o, name) => { const prefix = 'library-files/../'; if (name === portablePath) b.write(prefix + 'x'.repeat(name.length - prefix.length), o + 46); }),
      ];
      for (const duplicate of [metadataName(kind), portablePath]) {
        const zip = new AdmZip(valid); zip.addFile('x'.repeat(duplicate.length), Buffer.from('duplicate'));
        attacks.push(mutateCentral(zip.toBuffer(), (b, o, name) => { if (name === 'x'.repeat(duplicate.length)) b.write(duplicate, o + 46); }));
      }
      for (const bytes of attacks) {
        const file = path.join(root, `${crypto.randomUUID()}.zip`); await Bun.write(file, bytes);
        await rejectClean(kind, file);
      }
    });
  }

  const app = express(); app.use(express.json());
  // Inject only a transport failure, after the real controller has committed its work.
  app.use((req, res, next) => {
    if (req.headers['x-test-fail-response'] === '1') {
      const json = res.json;
      res.json = function () { this.json = json; throw new Error('Injected response serialization failure'); };
    }
    next();
  });
  app.use('/api/v1/games', gamesRouter); app.use('/api/v1/servers', serversRouter); app.use(errorHandler);
  const http = app.listen(0, '127.0.0.1');
  if (!http.listening) await new Promise<void>(resolve => http.once('listening', resolve));
  const address = http.address(); if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
  const origin = `http://127.0.0.1:${address.port}`;
  const remote = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    if (new URL(request.url).pathname.endsWith('/versions')) return new Response(null, { status: 404 });
    return request.url.endsWith('/manifest') ? Response.json(remoteManifest) : new Response(remoteBytes);
  } });
  let remoteManifest: Record<string, unknown> = {}; let remoteBytes = Buffer.alloc(0);
  const repo = db.insert(repos).values({ name: 'Fixture repo', baseUrl: remote.url.origin }).returning().get()!;
  afterAll(async () => { remote.stop(true); http.closeAllConnections(); await new Promise<void>(resolve => http.close(() => resolve())); });

  for (const kind of ['game', 'server'] as const) {
    it(`remote ${kind} compares embedded attachment metadata, allows ordinary repo edits, and preserves provenance`, async () => {
      const original = manifestFor(kind);
      remoteBytes = Buffer.from(await Bun.file(await outer(kind)).arrayBuffer());
      const invoke = () => kind === 'game' ? importGameFromRepo(repo.id, source.id) : importServerFromRepo(repo.id, String(host.id));
      remoteManifest = { ...original, name: 'Repository renamed', icon: null };
      const result = await invoke();
      await restored(kind, result.id);
      if (kind === 'game') expect(result).toMatchObject({ name: 'Repository renamed', sourceRepoId: repo.id, sourceGameId: source.id });
      else expect(result).toMatchObject({ sourceRepoId: repo.id, sourceServerId: String(host.id), status: 'stopped', pid: null, agentId: null });
      for (const libraryFiles of [undefined, { version: 1, items: [] }, { version: 1, items: [{ ...item, description: 'Tampered' }] }]) {
        remoteManifest = { ...original, libraryFiles };
        const before = snapshot(); const files = await disk();
        await expect(invoke()).rejects.toThrow(/attachment manifests/);
        expect(snapshot()).toEqual(before); expect(await disk()).toEqual(files);
      }
      remoteBytes = Buffer.from(await Bun.file(await outer(kind, { ...original, libraryFiles: undefined }, [])).arrayBuffer());
      remoteManifest = { ...original };
      const before = snapshot(); const files = await disk();
      await expect(invoke()).rejects.toThrow(/attachment manifests/);
      expect(snapshot()).toEqual(before); expect(await disk()).toEqual(files);
    });
  }

  it('direct game/server multipart imports require admin before ingestion and return 201 with restored links', async () => {
    const adminUser = db.insert(users).values({ email: 'admin@transfer.test', role: 'admin' }).returning().get()!;
    const regularUser = db.insert(users).values({ email: 'user@transfer.test', role: 'user' }).returning().get()!;
    const admin = (await createSession(adminUser.id)).token;
    const user = (await createSession(regularUser.id)).token;
    for (const kind of ['game', 'server'] as const) {
      const url = `${origin}/api/v1/${kind === 'game' ? 'games' : 'servers'}/import`;
      for (const [token, status] of [['', 401], [user, 403]] as const) {
        const before = snapshot(); const files = await disk();
        const response = await fetch(url, { method: 'POST', headers: { Cookie: `session=${token}`, 'Content-Type': 'multipart/form-data; boundary=broken' }, body: 'not multipart' });
        expect(response.status).toBe(status); await response.text();
        expect(snapshot()).toEqual(before); expect(await disk()).toEqual(files);
      }
      const form = new FormData(); form.set('file', Bun.file(await outer(kind)), 'export.zip');
      const response = await fetch(url, { method: 'POST', headers: { Cookie: `session=${admin}` }, body: form });
      expect(response.status).toBe(201);
      const resource = await response.json(); await restored(kind, resource.id);
    }
    const oversized = path.join(root, 'oversized.zip'); await Bun.write(oversized, Buffer.alloc(65537));
    const before = snapshot(); const files = await disk();
    await expect(importGameFromPath(oversized)).rejects.toThrow(/size limit/);
    const form = new FormData(); form.set('file', Bun.file(oversized), 'oversized.zip');
    const response = await fetch(`${origin}/api/v1/games/import`, { method: 'POST', headers: { Cookie: `session=${admin}` }, body: form });
    expect(response.status).toBe(400); await response.text();
    expect(snapshot()).toEqual(before); expect(await disk()).toEqual(files);
  });

  it('production HTTP export callers include linked attachments and never another record\'s links', async () => {
    const user = db.insert(users).values({ email: 'export@transfer.test', role: 'admin' }).returning().get()!;
    const token = (await createSession(user.id)).token;
    const unrelated = db.insert(games).values({ id: crypto.randomUUID(), name: 'Unattached', type: 'Custom' }).returning().get()!;
    for (const [url, metadata, count] of [
      [`games/${source.id}/export`, 'manifest.json', 1],
      [`servers/${host.id}/export`, 'game-server.json', 1],
      [`games/${unrelated.id}/export`, 'manifest.json', 0],
    ] as const) {
      const response = await fetch(`${origin}/api/v1/${url}`, { headers: { Cookie: `session=${token}` } });
      expect(response.status).toBe(200);
      const zip = new AdmZip(Buffer.from(await response.arrayBuffer()));
      const bundle = JSON.parse(zip.readAsText(metadata)).libraryFiles;
      expect(bundle.version).toBe(1); expect(bundle.items).toHaveLength(count);
      expect(zip.getEntries().filter(entry => entry.entryName.startsWith('library-files/'))).toHaveLength(count);
      for (const item of bundle.items) expect(zip.readFile(item.path)).toEqual(bytes);
    }
  });

  it('post-commit response failures do not roll back imported rows, links, or stored attachment bytes', async () => {
    const user = db.insert(users).values({ email: 'response-failure@transfer.test', role: 'admin' }).returning().get()!;
    const token = (await createSession(user.id)).token;
    for (const kind of ['game', 'server'] as const) {
      const before = snapshot();
      const form = new FormData(); form.set('file', Bun.file(await outer(kind)), 'export.zip');
      const response = await fetch(`${origin}/api/v1/${kind === 'game' ? 'games' : 'servers'}/import`, {
        method: 'POST', headers: { Cookie: `session=${token}`, 'x-test-fail-response': '1' }, body: form,
      });
      expect(response.status).toBe(500); await response.text();
      const after = snapshot();
      expect(after.files).toHaveLength(before.files.length);
      if (kind === 'game') {
        const created = after.games.filter(row => !before.games.some(prior => prior.id === row.id));
        expect(created).toHaveLength(1); await restored(kind, created[0]!.id);
      } else {
        const created = after.servers.filter(row => !before.servers.some(prior => prior.id === row.id));
        expect(created).toHaveLength(1); await restored(kind, created[0]!.id);
      }
      expect(Buffer.from(await Bun.file(sourcePath).arrayBuffer())).toEqual(bytes);
    }
  });
}
