import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { countAll, getGameById } from '@/db/games.repository';
import { createIngestService } from '@/ingest/ingest.service';
import { createScanService, type ScanSummary } from '@/ingest/scan.service';
import { createTestContext, TestContext, uploadForm } from './helpers/app';
import { makeGameZip, makeZip } from './helpers/zip';

describe('ScanService', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function placeZip(name: string, zip: Uint8Array): void {
    writeFileSync(path.join(ctx.config.REPO_ZIPS_DIR, name), zip);
  }

  function runScan(): Promise<ScanSummary> {
    const ingest = createIngestService({ config: ctx.config, db: ctx.db });
    return createScanService({ config: ctx.config, db: ctx.db, ingest }).run();
  }

  it('indexes zips found on disk', async () => {
    placeZip('game-a.zip', makeGameZip({ id: 'game-a', name: 'Game A' }));
    placeZip('game-b.zip', makeGameZip({ id: 'game-b', name: 'Game B' }));

    const summary = await runScan();
    expect(summary).toEqual({ scanned: 2, ingested: 2, skipped: 0, pruned: 0, errors: 0 });
    expect(countAll(ctx.db)).toBe(2);

    const res = await ctx.app.request('/games');
    const body = (await res.json()) as { items: Array<{ id: string }> };
    expect(body.items.map((item) => item.id)).toEqual(['game-a', 'game-b']);
  });

  it('skips already-ingested zips on subsequent scans', async () => {
    placeZip('game-a.zip', makeGameZip({ id: 'game-a', name: 'Game A' }));

    const first = await runScan();
    expect(first.ingested).toBe(1);

    const second = await runScan();
    expect(second).toEqual({ scanned: 1, ingested: 0, skipped: 1, pruned: 0, errors: 0 });
    expect(countAll(ctx.db)).toBe(1);
  });

  it('prunes rows whose zip has been deleted', async () => {
    placeZip('game-a.zip', makeGameZip({ id: 'game-a', name: 'Game A' }, { 'icon.png': new Uint8Array([1]) }));
    placeZip('game-b.zip', makeGameZip({ id: 'game-b', name: 'Game B' }));
    await runScan();

    rmSync(path.join(ctx.config.REPO_ZIPS_DIR, 'game-b.zip'));

    const summary = await runScan();
    expect(summary).toEqual({ scanned: 1, ingested: 0, skipped: 1, pruned: 1, errors: 0 });
    expect(countAll(ctx.db)).toBe(1);
    expect(getGameById(ctx.db, 'game-b')).toBeUndefined();
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-b'))).toBe(false);
    expect(getGameById(ctx.db, 'game-a')).toBeDefined();
  });

  it('skips an invalid zip without pruning an unrelated valid row', async () => {
    placeZip('valid-game.zip', makeGameZip({ id: 'valid-game', name: 'Valid Game' }));
    placeZip('broken.zip', makeZip({ 'readme.txt': 'no manifest here' }));

    const summary = await runScan();
    expect(summary).toEqual({ scanned: 2, ingested: 1, skipped: 0, pruned: 0, errors: 1 });
    expect(getGameById(ctx.db, 'valid-game')).toBeDefined();
    expect(getGameById(ctx.db, 'broken')).toBeUndefined();
  });

  it('keeps an existing row when its zip becomes unparseable', async () => {
    const upload = await ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(makeGameZip({ id: 'game-x', name: 'Game X' })),
    });
    expect(upload.status).toBe(201);

    // Corrupt the stored zip: it is still a valid archive but has no manifest.
    placeZip('game-x.zip', makeZip({ 'readme.txt': 'manifest gone' }));

    const summary = await runScan();
    expect(summary.errors).toBe(1);
    expect(summary.pruned).toBe(0);
    expect(getGameById(ctx.db, 'game-x')).toBeDefined();
  });

  it('renames a zip to match its manifest id', async () => {
    placeZip('wrong-name.zip', makeGameZip({ id: 'real-id', name: 'Real Game' }));

    const summary = await runScan();
    expect(summary.ingested).toBe(1);
    expect(existsSync(path.join(ctx.config.REPO_ZIPS_DIR, 'wrong-name.zip'))).toBe(false);
    expect(existsSync(path.join(ctx.config.REPO_ZIPS_DIR, 'real-id.zip'))).toBe(true);
    expect(getGameById(ctx.db, 'real-id')).toBeDefined();
  });

  it('ignores files that do not match the zip naming pattern', async () => {
    placeZip('notes.txt', makeGameZip({ id: 'game-a', name: 'Game A' }));
    placeZip('archive.zip.bak', makeGameZip({ id: 'game-b', name: 'Game B' }));

    const summary = await runScan();
    expect(summary.scanned).toBe(0);
    expect(countAll(ctx.db)).toBe(0);
  });

  it('removes image directories that no longer have a database row', async () => {
    const orphanDir = path.join(ctx.config.REPO_IMAGES_DIR, 'orphan');
    mkdirSync(orphanDir, { recursive: true });
    writeFileSync(path.join(orphanDir, 'icon.png'), 'x');

    const summary = await runScan();
    expect(summary).toEqual({ scanned: 0, ingested: 0, skipped: 0, pruned: 0, errors: 0 });
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'orphan'))).toBe(false);
  });
});
