import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { unzipSync } from 'fflate';
import { createTestContext, PUBLIC_URL, TestContext, uploadForm } from './helpers/app';
import { makeServerZip, makeZip } from './helpers/zip';

interface Summary {
  id: string;
  name: string;
  gameId: string | null;
  gameName: string | null;
  downloadUrl: string;
  size: number;
  sha256: string;
  updatedAt: string;
}

interface ListResponse {
  items: Summary[];
  meta: { page: number; perPage: number; total: number; totalPages: number };
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('GET /servers', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  async function list(query = ''): Promise<ListResponse> {
    const res = await ctx.app.request(`/servers${query}`);
    expect(res.status).toBe(200);
    return (await res.json()) as ListResponse;
  }

  async function seed(): Promise<void> {
    const servers = [
      { id: 1, name: 'Alpha Server', gameId: 'game-a', game_name: 'Alpha Game' },
      { id: 2, name: 'Bravo Server', gameId: 'game-b', game_name: 'Bravo Game' },
      { id: 3, name: 'Charlie Server', gameId: 'game-a', game_name: 'Alpha Game' },
    ];
    for (const server of servers) {
      const res = await ctx.app.request('/servers', {
        method: 'POST',
        body: uploadForm(makeServerZip(server)),
      });
      expect(res.status).toBe(201);
    }
  }

  it('returns an empty list and meta for a fresh database', async () => {
    const body = await list();
    expect(body).toEqual({
      items: [],
      meta: { page: 1, perPage: 20, total: 0, totalPages: 0 },
    });
  });

  it('returns summary objects with download URLs', async () => {
    await seed();
    const body = await list();
    expect(body.items).toHaveLength(3);

    const alpha = body.items.find((item) => item.id === '1');
    expect(alpha).toMatchObject({
      id: '1',
      name: 'Alpha Server',
      gameId: 'game-a',
      gameName: 'Alpha Game',
      downloadUrl: `${PUBLIC_URL}/servers/1/download`,
    });
    expect(typeof alpha?.size).toBe('number');
    expect(alpha?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof alpha?.updatedAt).toBe('string');
  });

  it('matches the search term against the name and game name', async () => {
    await seed();
    const byName = await list('?search=bravo');
    expect(byName.items.map((item) => item.id)).toEqual(['2']);

    const byGame = await list('?search=alpha%20game');
    expect(byGame.items.map((item) => item.id)).toEqual(['1', '3']);
  });

  it('filters by gameId exactly', async () => {
    await seed();
    const body = await list('?gameId=game-a');
    expect(body.items.map((item) => item.id)).toEqual(['1', '3']);
  });

  it('paginates results and reports the correct meta', async () => {
    await seed();
    const page1 = await list('?page=1&limit=2');
    expect(page1.items.map((item) => item.id)).toEqual(['1', '2']);
    expect(page1.meta).toEqual({ page: 1, perPage: 2, total: 3, totalPages: 2 });

    const page2 = await list('?page=2&limit=2');
    expect(page2.items.map((item) => item.id)).toEqual(['3']);
    expect(page2.meta).toEqual({ page: 2, perPage: 2, total: 3, totalPages: 2 });
  });

  it('rejects a non-positive page number', async () => {
    const res = await ctx.app.request('/servers?page=0');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /servers', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('ingests a server export and returns 201', async () => {
    const zip = makeServerZip({ id: 7, name: 'My Server', gameId: 'game-1' });
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(zip),
    });
    expect(res.status).toBe(201);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id: '7',
      name: 'My Server',
      gameId: 'game-1',
      downloadUrl: `${PUBLIC_URL}/servers/7/download`,
    });
    expect(body.size).toBe(zip.length);
    expect(body.sha256).toBe(sha256(zip));
    expect(existsSync(path.join(ctx.config.REPO_SERVER_ZIPS_DIR, '7.zip'))).toBe(true);
  });

  it('preserves optional file references in the manifest and downloaded archive', async () => {
    const fileReferences = {
      version: 1,
      libraryFiles: [{ sourceId: 7, entry: 'library-files/12345678-1234-4234-8234-123456789abc.zip' }],
      serverConfigLibraryFiles: [{ key: 'tools', sourceId: 7, sourceUrl: 'http://source.example/api/v1/library-files/7/download', entry: 'library-files/12345678-1234-4234-8234-123456789abc.zip' }],
      configs: [{ name: 'Server Config', sourceUrl: '/uploads/servers/configs/config-1.cfg', entry: 'configs/server.cfg' }],
    };

    for (const [id, references] of [[8, fileReferences], [9, undefined]] as const) {
      const zip = makeServerZip({ id, ...(references === undefined ? {} : { fileReferences: references }) });
      const upload = await ctx.app.request('/servers', { method: 'POST', body: uploadForm(zip) });
      expect(upload.status).toBe(201);

      const manifest = await ctx.app.request(`/servers/${id}/manifest`);
      expect(manifest.status).toBe(200);
      const manifestBody = (await manifest.json()) as Record<string, unknown>;
      expect(manifestBody.fileReferences).toEqual(references);
      expect(Object.hasOwn(manifestBody, 'fileReferences')).toBe(references !== undefined);

      const download = await ctx.app.request(`/servers/${id}/download`);
      expect(download.status).toBe(200);
      const downloadedZip = new Uint8Array(await download.arrayBuffer());
      expect(Buffer.from(downloadedZip).equals(Buffer.from(zip))).toBe(true);
      const downloadedManifest = JSON.parse(new TextDecoder().decode(unzipSync(downloadedZip)['game-server.json']));
      expect(downloadedManifest.fileReferences).toEqual(references);
      expect(Object.hasOwn(downloadedManifest, 'fileReferences')).toBe(references !== undefined);
    }
  });

  it('returns 200 when the same content is uploaded again', async () => {
    const zip = makeServerZip({ id: 7, name: 'My Server' });
    const first = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(zip),
    });
    expect(first.status).toBe(201);

    const second = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(zip),
    });
    expect(second.status).toBe(200);
  });

  it('rejects a zip without game-server.json', async () => {
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(makeZip({ 'readme.txt': 'no manifest' })),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
  });

  it('rejects a game-server.json larger than 1 MB', async () => {
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(makeServerZip({ padding: 'a'.repeat(1_000_001) })),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
  });

  it('rejects a non-zip body', async () => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'application/zip' }), 'x.zip');
    const res = await ctx.app.request('/servers', { method: 'POST', body: form });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
  });
});

describe('GET /servers/:id', () => {
  let ctx: TestContext;
  let zip: Uint8Array;

  beforeEach(async () => {
    ctx = createTestContext();
    zip = makeServerZip(
      { id: 5, name: 'Detail Server', gameId: 'game-9', game_name: 'Detail Game' },
      { 'archive/server-archive.zip': new Uint8Array([1, 2, 3]) },
    );
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(zip),
    });
    expect(res.status).toBe(201);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('returns the manifest plus download metadata', async () => {
    const res = await ctx.app.request('/servers/5');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id: '5',
      name: 'Detail Server',
      gameId: 'game-9',
      game_name: 'Detail Game',
      gamedigType: 'valve',
      downloadUrl: `${PUBLIC_URL}/servers/5/download`,
      size: zip.length,
      sha256: sha256(zip),
    });
  });

  it('returns the raw manifest', async () => {
    const res = await ctx.app.request('/servers/5/manifest');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.id).toBe(5);
    expect(body.name).toBe('Detail Server');
  });

  it('streams the export zip with caching headers', async () => {
    const res = await ctx.app.request('/servers/5/download');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="Detail_Server-5.zip"');
    expect(res.headers.get('etag')).toBe(`"${sha256(zip)}"`);
    expect(res.headers.get('content-length')).toBe(String(zip.length));
    expect(res.headers.get('x-archive-size')).toBe(String(zip.length));

    const body = new Uint8Array(await res.arrayBuffer());
    expect(Buffer.from(body).equals(Buffer.from(zip))).toBe(true);
  });

  it('returns 404 for an unknown server', async () => {
    const res = await ctx.app.request('/servers/999');
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe('NOT_FOUND');
  });

  it('returns 404 when the zip file is missing', async () => {
    const { rmSync } = await import('node:fs');
    rmSync(path.join(ctx.config.REPO_SERVER_ZIPS_DIR, '5.zip'));
    const res = await ctx.app.request('/servers/5/download');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Server archive not found', code: 'NOT_FOUND' });
  });
});

describe('PATCH /servers/:id', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = createTestContext();
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(makeServerZip({ id: 3, name: 'Old Name' })),
    });
    expect(res.status).toBe(201);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('renames the server and updates the stored manifest', async () => {
    const res = await ctx.app.request('/servers/3', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'New Name' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe('New Name');

    const list = await ctx.app.request('/servers?search=New%20Name');
    const listBody = (await list.json()) as ListResponse;
    expect(listBody.items.map((item) => item.id)).toEqual(['3']);
  });

  it('rejects an empty name', async () => {
    const res = await ctx.app.request('/servers/3', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '  ' }),
    });
    expect(res.status).toBe(400);
  });
});

describe('DELETE /servers/:id', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = createTestContext();
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(makeServerZip({ id: 4, name: 'Doomed Server' })),
    });
    expect(res.status).toBe(201);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('removes the row and zip', async () => {
    const res = await ctx.app.request('/servers/4', { method: 'DELETE' });
    expect(res.status).toBe(204);
    expect(existsSync(path.join(ctx.config.REPO_SERVER_ZIPS_DIR, '4.zip'))).toBe(false);

    const list = await ctx.app.request('/servers');
    const body = (await list.json()) as ListResponse;
    expect(body.items).toHaveLength(0);
  });
});

describe('server write auth', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext({ REPO_AUTH_TOKEN: 'secret' });
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function authHeaders(): Record<string, string> {
    return { authorization: 'Bearer secret' };
  }

  it('rejects an unauthenticated upload', async () => {
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(makeServerZip({ id: 1, name: 'Nope' })),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
  });

  it('rejects a wrong token', async () => {
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong' },
      body: uploadForm(makeServerZip({ id: 1, name: 'Nope' })),
    });
    expect(res.status).toBe(401);
  });

  it('accepts an authenticated upload', async () => {
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      headers: authHeaders(),
      body: uploadForm(makeServerZip({ id: 1, name: 'Allowed' })),
    });
    expect(res.status).toBe(201);
  });

  it('rejects an unauthenticated delete', async () => {
    const upload = await ctx.app.request('/servers', {
      method: 'POST',
      headers: authHeaders(),
      body: uploadForm(makeServerZip({ id: 2, name: 'Protected' })),
    });
    expect(upload.status).toBe(201);

    const res = await ctx.app.request('/servers/2', { method: 'DELETE' });
    expect(res.status).toBe(401);
  });

  it('rejects an unauthenticated rename', async () => {
    const upload = await ctx.app.request('/servers', {
      method: 'POST',
      headers: authHeaders(),
      body: uploadForm(makeServerZip({ id: 3, name: 'Protected' })),
    });
    expect(upload.status).toBe(201);

    const res = await ctx.app.request('/servers/3', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed' }),
    });
    expect(res.status).toBe(401);
  });
});

describe('server upload temp cleanup', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('removes the temp directory after a successful upload', async () => {
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(makeServerZip({ id: 1, name: 'Clean' })),
    });
    expect(res.status).toBe(201);
    expect(readdirSync(ctx.config.REPO_TMP_DIR)).toHaveLength(0);
  });

  it('removes the temp directory after a rejected upload', async () => {
    const res = await ctx.app.request('/servers', {
      method: 'POST',
      body: uploadForm(makeZip({ 'readme.txt': 'no manifest' })),
    });
    expect(res.status).toBe(400);
    expect(readdirSync(ctx.config.REPO_TMP_DIR)).toHaveLength(0);
  });
});
