import { afterAll, afterEach, expect, it, mock, spyOn } from 'bun:test';
import { cp, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';

// Keep real database/modules and external-boundary mocks isolated from other suites.
if (process.env.ARTWORK_ROUNDTRIP_CHILD !== '1') {
  it('imports portable artwork with real persistence and rollback', async () => {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      cwd: path.resolve(import.meta.dir, '../../..'),
      env: {
        ...process.env,
        ARTWORK_ROUNDTRIP_CHILD: '1',
        DATABASE_PATH: ':memory:',
        NODE_ENV: 'test',
        LOG_LEVEL: 'error',
        REPO_SSRF_DENY_PRIVATE: 'true',
      },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ exitCode, output: exitCode === 0 ? '' : stdout + stderr }).toEqual({ exitCode: 0, output: '' });
  }, 30_000);
} else {
  const root = await mkdtemp('/tmp/opencode/artwork-roundtrip-');
  await mkdir(path.join(root, 'src/db'), { recursive: true });
  await cp(path.resolve(import.meta.dir, '../../db/migrations'), path.join(root, 'src/db/migrations'), { recursive: true });
  process.env.LAN_NEXUS_ROOT = root;
  process.env.TMPDIR = root;

  const repoOrigin = 'https://repo.example.test';
  const artworkOrigin = 'https://artwork.example.test';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64');
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const requests: string[] = [];
  const dnsRequests: string[] = [];
  let manifest: Record<string, unknown>;
  let zipBytes: Buffer;
  let artworkAvailable = true;

  // Mock DNS itself, not safeFetch: production redirect and private-address checks run.
  mock.module('node:dns/promises', () => ({
    lookup: async (hostname: string) => {
      dnsRequests.push(hostname);
      if (!['repo.example.test', 'artwork.example.test'].includes(hostname)) {
        throw new Error(`Unexpected DNS lookup: ${hostname}`);
      }
      return [{ address: '8.8.8.8', family: 4 }];
    },
  }));
  const fixtureFetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requests.push(url);
    if (url === `${repoOrigin}/games/legacy/versions`) return new Response(null, { status: 404 });
    if (url === `${repoOrigin}/games/legacy/manifest`) return Response.json(manifest);
    if (url === `${repoOrigin}/games/legacy/download`) return new Response(new Uint8Array(zipBytes));
    if (url.startsWith(`${artworkOrigin}/`)) {
      if (!artworkAvailable || url.endsWith('/unavailable.png')) return new Response(null, { status: 502 });
      if (url.endsWith('/icon.png')) return new Response(new Uint8Array(png));
      if (url.endsWith('/hero.gif')) return new Response(new Uint8Array(gif));
    }
    throw new Error(`Unexpected network request: ${url}`);
  }, { preconnect: fetch.preconnect });
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(fixtureFetch);

  const { db } = await import('@/db/client');
  const { games, repos } = await import('@/db/schema');
  const { importGameFromRepo } = await import('@/modules/repos/importer/importer.service');
  const { exportGame } = await import('./games.export');
  const { bufferZip } = await import('@/shared/utils/zip-export.test-helper');
  const { eq, sql } = await import('drizzle-orm');
  const repo = db.insert(repos).values({ name: 'Fixture repo', baseUrl: repoOrigin }).returning().get()!;

  function fixture(images: Record<string, unknown>, embedded: Record<string, Buffer> = {}) {
    manifest = { id: 'legacy', name: 'Legacy artwork', type: 'Other', ...images };
    const zip = new AdmZip();
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)));
    for (const [name, bytes] of Object.entries(embedded)) zip.addFile(name, bytes);
    zipBytes = zip.toBuffer();
  }

  async function uploadedFiles(): Promise<string[]> {
    const base = path.join(root, 'public/uploads');
    try { return (await readdir(base, { recursive: true })).sort(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  async function assertLocalImage(url: unknown, bytes: Buffer) {
    expect(url).toMatch(/^\/uploads\/games\/[\w-]+\.(png|gif)$/);
    expect(Buffer.from(await Bun.file(path.join(root, 'public', String(url))).arrayBuffer()).toString('hex')).toBe(bytes.toString('hex'));
  }

  afterEach(() => {
    artworkAvailable = true;
    requests.length = 0;
    dnsRequests.length = 0;
  });
  afterAll(async () => {
    fetchMock.mockRestore();
    mock.restore();
    await rm(root, { recursive: true, force: true });
  });

  it('localizes old URL-only artwork before inserting a fresh game', async () => {
    fixture({ icon: `${artworkOrigin}/icon.png`, heroImage: `${artworkOrigin}/hero.gif`, logo: null });
    const result = await importGameFromRepo(repo.id, 'legacy');
    if (typeof result.id !== 'string') throw new Error('Imported game must have a string ID');
    const row = db.select().from(games).where(eq(games.id, result.id)).get()!;
    expect(row).toMatchObject({ sourceRepoId: repo.id, sourceGameId: 'legacy', logo: null });
    expect(row.id).not.toBe('legacy');
    await assertLocalImage(row.icon, png);
    await assertLocalImage(row.heroImage, gif);
    expect(dnsRequests).toContain('artwork.example.test');
  });

  it('combines bundled and URL-only images without fetching bundled artwork', async () => {
    fixture({ icon: 'images/bundled.png', heroImage: `${artworkOrigin}/hero.gif`, headerImage: null }, {
      'images/bundled.png': png,
    });
    const result = await importGameFromRepo(repo.id, 'legacy');
    await assertLocalImage(result.icon, png);
    await assertLocalImage(result.heroImage, gif);
    expect(result.headerImage).toBeNull();
    expect(requests.filter(url => url.startsWith(artworkOrigin))).toEqual([`${artworkOrigin}/hero.gif`]);
  });

  it('exports an imported game that remains self-contained when its artwork source goes offline', async () => {
    fixture({ icon: `${artworkOrigin}/icon.png`, heroImage: `${artworkOrigin}/hero.gif` });
    const first = await importGameFromRepo(repo.id, 'legacy');
    if (typeof first.id !== 'string') throw new Error('Imported game must have a string ID');
    const row = db.select().from(games).where(eq(games.id, first.id)).get()!;
    const exported = await bufferZip(await exportGame(row));
    const zip = new AdmZip(exported.buffer);
    const exportedManifest = JSON.parse(zip.getEntry('manifest.json')!.getData().toString());
    for (const [field, bytes] of [['icon', png], ['heroImage', gif]] as const) {
      expect(exportedManifest[field]).toMatch(/^images\//);
      expect(zip.getEntry(exportedManifest[field])!.getData()).toEqual(bytes);
    }
    // The repo routes keep the requested identity, while serving the exported contents.
    manifest = { ...exportedManifest, id: 'legacy' };
    zipBytes = exported.buffer;
    artworkAvailable = false;
    requests.length = 0;
    const second = await importGameFromRepo(repo.id, 'legacy');
    expect(second.id).not.toBe(first.id);
    expect(second.icon).not.toBe(first.icon);
    await assertLocalImage(second.icon, png);
    await assertLocalImage(second.heroImage, gif);
    expect(requests).toEqual([
      `${repoOrigin}/games/legacy/versions`,
      `${repoOrigin}/games/legacy/manifest`, `${repoOrigin}/games/legacy/download`,
    ]);
  });

  it('rolls back extracted files and earlier downloads when a later artwork source fails', async () => {
    fixture({ icon: `${artworkOrigin}/icon.png`, logo: 'images/bundled.png', heroImage: `${artworkOrigin}/unavailable.png` }, {
      'images/bundled.png': png,
    });
    const beforeFiles = await uploadedFiles();
    const beforeRows = db.select().from(games).all();
    await expect(importGameFromRepo(repo.id, 'legacy')).rejects.toThrow();
    expect(requests).toContain(`${artworkOrigin}/icon.png`);
    expect(requests).toContain(`${artworkOrigin}/unavailable.png`);
    expect(db.select().from(games).all()).toEqual(beforeRows);
    expect(await uploadedFiles()).toEqual(beforeFiles);
  });

  it('removes both downloaded and extracted artwork when the database rejects the new row', async () => {
    fixture({ icon: 'images/bundled.png', heroImage: `${artworkOrigin}/hero.gif` }, { 'images/bundled.png': png });
    const beforeFiles = await uploadedFiles();
    const beforeRows = db.select().from(games).all();
    db.run(sql`CREATE TRIGGER reject_artwork_fixture BEFORE INSERT ON games BEGIN SELECT RAISE(ABORT, 'fixture insert rejection'); END`);
    try {
      await expect(importGameFromRepo(repo.id, 'legacy')).rejects.toThrow('fixture insert rejection');
      expect(requests).toContain(`${artworkOrigin}/hero.gif`);
      expect(db.select().from(games).all()).toEqual(beforeRows);
      expect(await uploadedFiles()).toEqual(beforeFiles);
    } finally {
      db.run(sql`DROP TRIGGER reject_artwork_fixture`);
    }
  });
}
