import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { countAll, getGameById } from '@/db/games.repository';
import { listRevisions } from '@/db/revisions.repository';
import { revisionSnapshotPath } from '@/ingest/revision-snapshot';
import {
  createTestContext,
  PUBLIC_URL,
  TestContext,
  uploadForm,
} from './helpers/app';
import { makeGameZip, makeManifest, makeZip, manifestJson, PNG_BYTES } from './helpers/zip';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('POST /games', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  async function upload(zip: Uint8Array, filename?: string) {
    return ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(zip, filename),
    });
  }

  it('ingests a valid game export', async () => {
    const zip = makeGameZip({ id: 'game-1', name: 'Test Game' }, { 'icon.png': PNG_BYTES });
    const res = await upload(zip);
    expect(res.status).toBe(201);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.id).toBe('game-1');
    expect(body.name).toBe('Test Game');
    expect(body.size).toBe(zip.length);
    expect(body.sha256).toBe(sha256(zip));
    expect(body.icon).toBe(`${PUBLIC_URL}/games/game-1/images/icon.png`);
    expect(body.downloadUrl).toBe(`${PUBLIC_URL}/games/game-1/download`);

    expect(existsSync(path.join(ctx.config.REPO_ZIPS_DIR, 'game-1.zip'))).toBe(true);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'))).toBe(true);

    const row = getGameById(ctx.db, 'game-1');
    expect(row).toBeDefined();
    expect(row?.sha256).toBe(sha256(zip));
    expect(row?.size).toBe(zip.length);
    expect(countAll(ctx.db)).toBe(1);
  });

  it('is idempotent when the same bytes are uploaded twice', async () => {
    const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });

    const first = await upload(zip);
    expect(first.status).toBe(201);

    const second = await upload(zip);
    expect(second.status).toBe(200);
    const body = (await second.json()) as Record<string, unknown>;
    expect(body.id).toBe('game-1');
    expect(body.sha256).toBe(sha256(zip));
    expect(countAll(ctx.db)).toBe(1);
  });

  it('handles concurrent uploads of the same export idempotently', async () => {
    const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });

    const [first, second] = await Promise.all([upload(zip), upload(zip)]);

    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([200, 201]);
    expect(countAll(ctx.db)).toBe(1);
  });

  it('replaces an existing game when the bytes change', async () => {
    const v1 = makeGameZip({ id: 'game-1', name: 'Old Name' }, { 'old.png': PNG_BYTES });
    const v2 = makeGameZip({ id: 'game-1', name: 'New Name' }, { 'new.png': PNG_BYTES });

    await upload(v1);
    const res = await upload(v2);
    expect(res.status).toBe(201);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe('New Name');
    expect(body.sha256).toBe(sha256(v2));

    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'new.png'))).toBe(true);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'old.png'))).toBe(false);
    expect(countAll(ctx.db)).toBe(1);
    expect(listRevisions(ctx.db, 'game', 'game-1').map((revision) => revision.sha256))
      .toEqual([sha256(v2), sha256(v1)]);
    expect(readFileSync(revisionSnapshotPath(ctx.config.REPO_ZIPS_DIR, sha256(v1)))).toEqual(Buffer.from(v1));
    expect(readFileSync(revisionSnapshotPath(ctx.config.REPO_ZIPS_DIR, sha256(v2)))).toEqual(Buffer.from(v2));
  });

  it('preserves created_at and ingested_at when re-ingesting changed bytes', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));
    const before = getGameById(ctx.db, 'game-1');

    const res = await upload(makeGameZip({ id: 'game-1', name: 'New Name' }));
    expect(res.status).toBe(201);

    const after = getGameById(ctx.db, 'game-1');
    expect(after?.name).toBe('New Name');
    expect(after?.created_at).toBe(before?.created_at);
    expect(after?.ingested_at).toBe(before?.ingested_at);
  });

  it('re-ingests the archive when the stored zip is missing', async () => {
    const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });
    const first = await upload(zip);
    expect(first.status).toBe(201);

    rmSync(path.join(ctx.config.REPO_ZIPS_DIR, 'game-1.zip'));

    const second = await upload(zip);
    expect(second.status).toBe(201);
    expect(existsSync(path.join(ctx.config.REPO_ZIPS_DIR, 'game-1.zip'))).toBe(true);
    expect(countAll(ctx.db)).toBe(1);
  });

  it('rejects non-zip uploads', async () => {
    const res = await upload(new TextEncoder().encode('this is not a zip'));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(countAll(ctx.db)).toBe(0);
  });

  it('rejects a zip without manifest.json', async () => {
    const res = await upload(makeZip({ 'readme.txt': 'hello' }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
    expect(countAll(ctx.db)).toBe(0);
  });

  it('rejects a manifest missing id, name, or type', async () => {
    for (const key of ['id', 'name', 'type']) {
      const manifest = makeManifest();
      delete manifest[key];
      const res = await upload(makeZip({ 'manifest.json': JSON.stringify(manifest) }));
      expect(res.status).toBe(400);
    }
    expect(countAll(ctx.db)).toBe(0);
  });

  it('rejects an invalid manifest id', async () => {
    const res = await upload(makeGameZip({ id: '../evil' }));
    expect(res.status).toBe(400);
    expect(countAll(ctx.db)).toBe(0);
    expect(existsSync(path.join(ctx.dir, 'evil.zip'))).toBe(false);
  });

  it('rejects an id containing a path separator', async () => {
    const res = await upload(makeGameZip({ id: 'evil/id' }));
    expect(res.status).toBe(400);
    expect(countAll(ctx.db)).toBe(0);
  });

  it('rejects malformed manifest JSON', async () => {
    const res = await upload(makeZip({ 'manifest.json': '{not valid json' }));
    expect(res.status).toBe(400);
    expect(countAll(ctx.db)).toBe(0);
  });

  it('rejects zip-slip entries without storing any part of the export', async () => {
    const zip = makeZip({
      'manifest.json': manifestJson({ id: 'game-1' }),
      'images/../../evil.png': PNG_BYTES,
    });
    const res = await upload(zip);
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty('code', 'VALIDATION_ERROR');
    expect(countAll(ctx.db)).toBe(0);
    expect((await ctx.app.request('/games/game-1')).status).toBe(404);
    expect((await ctx.app.request('/games/game-1/download')).status).toBe(404);
    expect(readdirSync(ctx.config.REPO_ZIPS_DIR)).toEqual([]);
    expect(readdirSync(ctx.config.REPO_IMAGES_DIR)).toEqual([]);
    expect(readdirSync(ctx.config.REPO_TMP_DIR)).toEqual([]);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'evil.png'))).toBe(false);
    expect(existsSync(path.join(ctx.dir, 'evil.png'))).toBe(false);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'evil.png'))).toBe(false);
  });

  it('rejects absolute and backslash entry names without storing any part of the export', async () => {
    const zip = makeZip({
      'manifest.json': manifestJson({ id: 'game-1' }),
      '/absolute.png': PNG_BYTES,
      'images\\..\\evil.png': PNG_BYTES,
    });
    const res = await upload(zip);
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty('code', 'VALIDATION_ERROR');
    expect(countAll(ctx.db)).toBe(0);
    expect((await ctx.app.request('/games/game-1')).status).toBe(404);
    expect((await ctx.app.request('/games/game-1/download')).status).toBe(404);
    expect(readdirSync(ctx.config.REPO_ZIPS_DIR)).toEqual([]);
    expect(readdirSync(ctx.config.REPO_IMAGES_DIR)).toEqual([]);
    expect(readdirSync(ctx.config.REPO_TMP_DIR)).toEqual([]);
    expect(existsSync(path.join(ctx.dir, 'absolute.png'))).toBe(false);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'evil.png'))).toBe(false);
  });

  it('rejects an upload with no file part', async () => {
    const form = new FormData();
    form.append('not-file', new Blob([makeGameZip()], { type: 'application/zip' }), 'game.zip');
    const res = await ctx.app.request('/games', {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(400);
    expect(countAll(ctx.db)).toBe(0);
  });

  it('restores the previous archive and images when the database write fails', async () => {
    const v1 = makeGameZip({ id: 'game-1', name: 'Old Name' }, { 'old.png': PNG_BYTES });
    const first = await upload(v1);
    expect(first.status).toBe(201);

    ctx.db
      .query(
        `CREATE TRIGGER fail_ingest_insert BEFORE INSERT ON games
         WHEN NEW.name = 'New Name'
         BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`,
      )
      .run();

    const v2 = makeGameZip({ id: 'game-1', name: 'New Name' }, { 'new.png': PNG_BYTES });
    const second = await upload(v2);
    expect(second.status).toBe(500);
    expect(((await second.json()) as { code: string }).code).toBe('INTERNAL_ERROR');

    const restored = readFileSync(path.join(ctx.config.REPO_ZIPS_DIR, 'game-1.zip'));
    expect(createHash('sha256').update(restored).digest('hex')).toBe(sha256(v1));

    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'old.png'))).toBe(true);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'new.png'))).toBe(false);

    const row = getGameById(ctx.db, 'game-1');
    expect(row?.name).toBe('Old Name');
    expect(row?.sha256).toBe(sha256(v1));

    expect(readdirSync(ctx.config.REPO_ZIPS_DIR).sort()).toEqual(['.revisions', 'game-1.zip']);
    expect(listRevisions(ctx.db, 'game', 'game-1').map((revision) => revision.sha256)).toEqual([sha256(v1)]);
    expect(readdirSync(ctx.config.REPO_IMAGES_DIR)).toEqual(['game-1']);
  });
});
