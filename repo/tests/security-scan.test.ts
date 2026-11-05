import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { countAll, getGameById } from '@/db/games.repository';
import { createIngestService } from '@/ingest/ingest.service';
import { createScanService, type ScanOptions, type ScanSummary } from '@/ingest/scan.service';
import { createTestContext, TestContext } from './helpers/app';
import { makeGameZip } from './helpers/zip';

describe('ScanService prune safety', () => {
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

  function runScan(options?: ScanOptions): Promise<ScanSummary> {
    const ingest = createIngestService({ config: ctx.config, db: ctx.db });
    return createScanService({ config: ctx.config, db: ctx.db, ingest }).run(options);
  }

  async function expectRejection(promise: Promise<unknown>): Promise<void> {
    let threw = false;
    try {
      await promise;
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  }

  it('does not prune rows or files when prune is false', async () => {
    placeZip(
      'game-a.zip',
      makeGameZip({ id: 'game-a', name: 'Game A' }, { 'icon.png': new Uint8Array([1, 2, 3]) }),
    );
    await runScan();
    expect(countAll(ctx.db)).toBe(1);

    rmSync(path.join(ctx.config.REPO_ZIPS_DIR, 'game-a.zip'));

    const summary = await runScan({ prune: false });
    expect(summary.pruned).toBe(0);
    expect(countAll(ctx.db)).toBe(1);
    expect(getGameById(ctx.db, 'game-a')).toBeDefined();
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-a'))).toBe(true);
  });

  it('prunes missing zips by default', async () => {
    placeZip(
      'game-a.zip',
      makeGameZip({ id: 'game-a', name: 'Game A' }, { 'icon.png': new Uint8Array([1, 2, 3]) }),
    );
    await runScan();

    rmSync(path.join(ctx.config.REPO_ZIPS_DIR, 'game-a.zip'));

    const summary = await runScan();
    expect(summary.pruned).toBe(1);
    expect(countAll(ctx.db)).toBe(0);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-a'))).toBe(false);
  });

  it('aborts without deleting rows when the zips directory cannot be read', async () => {
    placeZip('game-a.zip', makeGameZip({ id: 'game-a', name: 'Game A' }));
    await runScan();
    expect(countAll(ctx.db)).toBe(1);

    // Point the zips dir at a regular file so it cannot be created or listed.
    const blocker = path.join(ctx.dir, 'not-a-directory');
    writeFileSync(blocker, 'blocked');
    ctx.config.REPO_ZIPS_DIR = blocker;

    await expectRejection(runScan());
    expect(countAll(ctx.db)).toBe(1);
    expect(getGameById(ctx.db, 'game-a')).toBeDefined();
  });
});
