import { expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

if (process.env.GAME_UPGRADE_TEST_CHILD !== '1') {
  it('upgrades games through isolated HTTP routes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'game-upgrade-'));
    try {
      await mkdir(join(root, 'src/db'), { recursive: true });
      await symlink(fileURLToPath(new URL('../src/db/migrations', import.meta.url)), join(root, 'src/db/migrations'), 'dir');
      const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
        env: { ...process.env, GAME_UPGRADE_TEST_CHILD: '1', LAN_NEXUS_ROOT: root, DATABASE_PATH: ':memory:', NODE_ENV: 'test', LOG_LEVEL: 'error', REPO_SSRF_DENY_PRIVATE: 'false' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const timer = setTimeout(() => child.kill(), 30000);
      try {
        const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
      } finally { clearTimeout(timer); }
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 35000);
} else {
  it('pins the requested version and commits only against unchanged local state', async () => {
    const { createApp } = await import('../src/app');
    const { db } = await import('../src/db/client');
    const { repos, users, games, servers, agents, libraryFiles, gameLibraryFiles } = await import('../src/db/schema');
    const { createSession } = await import('../src/auth/session');
    const { acquireTransferLease } = await import('../src/shared/utils/transfer-admission');
    const { eq } = await import('drizzle-orm');
    const generation = 'c0c6d9ab-737b-420e-b7f2-4aeb9ce77b34';
    const attachmentZip = new AdmZip();
    attachmentZip.addFile('readme.txt', Buffer.from('new attachment'));
    const attachment = attachmentZip.toBuffer();
    const entry = 'library-files/11111111-1111-4111-8111-111111111111.zip';
    const manifest = { id: 'remote', name: 'New Game', type: 'archive', status: 'Published', gamedigType: 'new-type', queryPort: 2222,
      play: 'newScript()', icon: 'images/icon.png', libraryFiles: { version: 1, items: [{ path: entry, name: 'Tools', description: 'Tools', os: 'any', originalFilename: 'tools.zip', size: attachment.length }] } };
    const zip = new AdmZip();
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)));
    zip.addFile(entry, attachment);
    zip.addFile('images/icon.png', Buffer.from('image bytes'));
    const bytes = zip.toBuffer();
    const digest = createHash('sha256').update(bytes).digest('hex');
    const revision = { generation, revision: 2, sha256: digest, size: bytes.length, createdAt: '2026-12-06T00:00:00.000Z' };
    let behavior = 'normal';
    let remoteGeneration = generation;
    let startDownload: (() => void) | undefined;
    let resumeDownload: (() => void) | undefined;
    const requests: string[] = [];
    const remote = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const url = new URL(request.url);
      requests.push(url.pathname + url.search);
      expect(request.headers.has('authorization')).toBe(false);
      if (url.pathname.endsWith('/versions')) return Response.json({ items: [url.searchParams.get('before') === '2'
        ? { ...revision, revision: 1, sha256: (behavior === 'provenance' ? 'b' : 'a').repeat(64) }
        : url.search ? revision : { ...revision, generation: remoteGeneration, revision: 3 }], nextBefore: null });
      if (url.pathname.endsWith('/manifest')) return Response.json(behavior === 'manifest' ? { ...manifest, name: 'Tampered' } : manifest);
      if (url.pathname.endsWith('/download')) {
        if (behavior === 'pause') await new Promise<void>(resolve => { resumeDownload = resolve; startDownload?.(); });
        return new Response(new Uint8Array(behavior === 'digest' ? Buffer.alloc(bytes.length) : bytes));
      }
      return new Response(null, { status: 404 });
    } });
    const http = createApp().listen(0, '127.0.0.1');
    try {
      if (!http.listening) await new Promise<void>(resolve => http.once('listening', resolve));
      const address = http.address();
      if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
      const origin = `http://127.0.0.1:${address.port}`;
      const repo = db.insert(repos).values({ name: 'Source', baseUrl: remote.url.origin, authToken: 'secret' }).returning().get()!;
      async function cookie(role: string) {
        const user = db.insert(users).values({ email: `${role}@example.test`, role }).returning().get()!;
        return `session=${(await createSession(user.id)).token}`;
      }
      const admin = await cookie('admin');
      const moderator = await cookie('moderator');
      const user = await cookie('user');
      const game = db.insert(games).values({ id: crypto.randomUUID(), name: 'Old Game', type: 'archive', status: 'Draft', queryPort: 1111,
        gamedigType: 'old-type', sourceRepoId: repo.id, sourceGameId: 'remote', sourceRepoGeneration: generation,
        sourceRevision: 1, sourceRevisionDigest: 'a'.repeat(64), play: 'oldScript()' }).returning().get()!;
      const agent = db.insert(agents).values({ name: 'Agent', os: 'linux', ip: '127.0.0.1' }).returning().get()!;
      const first = db.insert(servers).values({ name: 'Old Game Server', nameAuto: true, gameId: game.id, agentId: agent.id, status: 'running', pid: 123,
        queryPort: 1111, serverPort: 1001, gamedigType: 'old-type' }).returning().get()!;
      const second = db.insert(servers).values({ name: 'Custom', gameId: game.id, agentId: agent.id, queryPort: 2222, serverPort: 3001, gamedigType: 'custom' }).returning().get()!;
      const oldAttachmentZip = new AdmZip();
      oldAttachmentZip.addFile('readme.txt', Buffer.from('old shared attachment'));
      const oldAttachment = oldAttachmentZip.toBuffer();
      const manualFile = db.insert(libraryFiles).values({ name: 'Manual', description: 'Keep', os: 'any', originalFilename: 'manual.zip', storedFilename: `${crypto.randomUUID()}.zip`, size: oldAttachment.length }).returning().get()!;
      const oldAttachmentPath = join(process.env.LAN_NEXUS_ROOT!, 'data/library-files', manualFile.storedFilename);
      await mkdir(join(process.env.LAN_NEXUS_ROOT!, 'data/library-files'), { recursive: true });
      await Bun.write(oldAttachmentPath, oldAttachment);
      db.insert(gameLibraryFiles).values({ gameId: game.id, libraryFileId: manualFile.id }).run();
      const otherGame = db.insert(games).values({ id: crypto.randomUUID(), name: 'Other Game', type: 'archive' }).returning().get()!;
      db.insert(gameLibraryFiles).values({ gameId: otherGame.id, libraryFileId: manualFile.id }).run();
      const endpoint = `${origin}/api/v1/games/${game.id}/repository-upgrade`;
      const token = async () => (await (await fetch(endpoint, { headers: { Cookie: admin } })).json()).localToken as string;
      const send = (localToken: string, session = admin, target = revision) => fetch(endpoint, { method: 'POST', headers: { Cookie: session, 'Content-Type': 'application/json' },
        body: JSON.stringify({ generation: target.generation, revision: target.revision, digest: target.sha256, localToken }) });
      const files = async () => Promise.all(['public/uploads/games', 'public/uploads/games/archives', 'data/library-files'].map(directory => readdir(join(process.env.LAN_NEXUS_ROOT!, directory)).catch(() => [] as string[])));
      const initialToken = await token();
      const noAuth = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect(noAuth.status).toBe(401);
      expect((await send(initialToken, moderator)).status).toBe(403);
      expect((await send(initialToken, user)).status).toBe(403);
      expect((await send('0'.repeat(64))).status).toBe(409);
      expect((await send(initialToken, admin, { ...revision, revision: 1 })).status).toBe(409);
      expect((await send(initialToken, admin, { ...revision, generation: 'c0c6d9ab-737b-420e-b7f2-4aeb9ce77b35' })).status).toBe(409);
      expect((await send(initialToken, admin, { ...revision, sha256: 'f'.repeat(64) })).status).toBe(409);
      behavior = 'provenance';
      expect((await send(initialToken)).status).toBe(409);
      behavior = 'normal';
      const leases = [acquireTransferLease(), acquireTransferLease()];
      try { expect((await send(initialToken)).status).toBe(503); }
      finally { leases.forEach(lease => lease.release()); }
      for (const failure of ['digest', 'manifest', 'normal']) {
        behavior = failure;
        const beforeGame = db.select().from(games).where(eq(games.id, game.id)).get();
        const beforeServers = db.select().from(servers).all();
        const beforeFiles = await files();
        const response = await send(initialToken);
        expect(response.status).toBe(failure === 'normal' ? 409 : 400);
        expect(db.select().from(games).where(eq(games.id, game.id)).get()).toEqual(beforeGame);
        expect(db.select().from(servers).all()).toEqual(beforeServers);
        expect(await files()).toEqual(beforeFiles);
      }
      db.update(servers).set({ queryPort: 3333 }).where(eq(servers.id, second.id)).run();
      const extraFile = db.insert(libraryFiles).values({ name: 'Concurrent', description: 'Keep', os: 'any', originalFilename: 'concurrent.zip', storedFilename: `${crypto.randomUUID()}.zip`, size: 12 }).returning().get()!;
      for (const change of ['game', 'attachment', 'repository', 'remote']) {
        behavior = 'pause';
        const beforeFiles = await files();
        const started = new Promise<void>(resolve => { startDownload = resolve; });
        const pending = send(await token());
        await started;
        if (change === 'game') db.update(games).set({ description: 'Concurrent edit' }).where(eq(games.id, game.id)).run();
        if (change === 'attachment') db.insert(gameLibraryFiles).values({ gameId: game.id, libraryFileId: extraFile.id }).run();
        if (change === 'repository') db.update(repos).set({ baseUrl: 'http://localhost:12345' }).where(eq(repos.id, repo.id)).run();
        if (change === 'remote') remoteGeneration = 'c0c6d9ab-737b-420e-b7f2-4aeb9ce77b35';
        resumeDownload!();
        expect((await pending).status).toBe(409);
        expect(await files()).toEqual(beforeFiles);
        if (change === 'repository') db.update(repos).set({ baseUrl: repo.baseUrl }).where(eq(repos.id, repo.id)).run();
        remoteGeneration = generation;
      }
      expect(db.select().from(games).where(eq(games.id, game.id)).get()!.description).toBe('Concurrent edit');
      behavior = 'normal';
      const beforeRollback = db.select().from(gameLibraryFiles).all();
      const beforeRollbackLibrary = db.select().from(libraryFiles).all();
      const beforeRollbackGame = db.select().from(games).where(eq(games.id, game.id)).get();
      const beforeRollbackServers = db.select().from(servers).all();
      const beforeRollbackFiles = await files();
      db.run(`CREATE TRIGGER fail_game_attachment BEFORE INSERT ON game_library_files BEGIN SELECT RAISE(ABORT, 'forced attachment failure'); END`);
      try {
        expect((await send(await token())).status).toBe(500);
        expect(db.select().from(gameLibraryFiles).all()).toEqual(beforeRollback);
        expect(db.select().from(libraryFiles).all()).toEqual(beforeRollbackLibrary);
        expect(db.select().from(games).where(eq(games.id, game.id)).get()).toEqual(beforeRollbackGame);
        expect(db.select().from(servers).all()).toEqual(beforeRollbackServers);
        expect(await files()).toEqual(beforeRollbackFiles);
      } finally {
        db.run('DROP TRIGGER fail_game_attachment');
      }
      requests.length = 0;
      const response = await send(await token());
      expect(response.status).toBe(200);
      expect(requests).toContain(`/games/remote/versions?before=3`);
      expect(requests).toContain(`/games/remote/versions/${generation}/2/download`);
      const updated = db.select().from(games).where(eq(games.id, game.id)).get()!;
      expect(updated).toMatchObject({ id: game.id, name: 'New Game', status: 'Draft', sourceRepoId: repo.id, sourceGameId: 'remote', sourceRevision: 2, sourceRevisionDigest: digest, play: 'newScript()' });
      expect(updated.createdAt).toEqual(game.createdAt);
      const upgradedLinks = db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, game.id)).all();
      expect(upgradedLinks).toHaveLength(1);
      expect(upgradedLinks[0]!.libraryFileId).not.toBe(manualFile.id);
      expect(upgradedLinks[0]!.libraryFileId).not.toBe(extraFile.id);
      const importedFile = db.select().from(libraryFiles).where(eq(libraryFiles.id, upgradedLinks[0]!.libraryFileId)).get()!;
      expect(importedFile).toMatchObject({ name: 'Tools' });
      expect(await readFile(join(process.env.LAN_NEXUS_ROOT!, 'data/library-files', importedFile.storedFilename))).toEqual(attachment);
      expect(db.select().from(libraryFiles).where(eq(libraryFiles.id, manualFile.id)).get()).toEqual(manualFile);
      expect(await readFile(oldAttachmentPath)).toEqual(oldAttachment);
      expect(db.select().from(gameLibraryFiles).where(eq(gameLibraryFiles.gameId, otherGame.id)).all()).toMatchObject([{ gameId: otherGame.id, libraryFileId: manualFile.id }]);
      expect(db.select().from(servers).where(eq(servers.id, first.id)).get()).toMatchObject({ name: 'New Game Server', queryPort: 2222, gamedigType: 'new-type', status: 'running', pid: 123 });
      expect(db.select().from(servers).where(eq(servers.id, second.id)).get()).toMatchObject({ name: 'Custom', queryPort: 3333, gamedigType: 'custom' });
      const edit = await fetch(`${origin}/api/v1/games/${game.id}`, { method: 'PATCH', headers: { Cookie: admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Edited Game', gamedigType: 'edited-type' }) });
      expect(edit.status).toBe(200);
      expect(db.select().from(servers).where(eq(servers.id, first.id)).get()).toMatchObject({ name: 'Edited Game Server', gamedigType: 'edited-type' });
      expect(db.select().from(servers).where(eq(servers.id, second.id)).get()).toMatchObject({ name: 'Custom', gamedigType: 'custom' });
    } finally {
      remote.stop(true);
      http.closeAllConnections();
      await new Promise<void>(resolve => http.close(() => resolve()));
    }
  }, 25000);
}