import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { countAllServers, getServerById } from '@/db/servers.repository';
import { createServerIngestService } from '@/ingest/servers-ingest';
import { createServerScanService, type ServerScanSummary } from '@/ingest/servers-scan';
import { createTestContext, TestContext } from './helpers/app';
import { makeServerZip, makeZip } from './helpers/zip';

describe('ServerScanService', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function placeZip(name: string, zip: Uint8Array): void {
    writeFileSync(path.join(ctx.config.REPO_SERVER_ZIPS_DIR, name), zip);
  }

  function runScan(): Promise<ServerScanSummary> {
    const ingest = createServerIngestService({ config: ctx.config, db: ctx.db });
    return createServerScanService({ config: ctx.config, db: ctx.db, ingest }).run();
  }

  it('indexes zips found on disk', async () => {
    placeZip('1.zip', makeServerZip({ id: 1, name: 'Server One' }));
    placeZip('2.zip', makeServerZip({ id: 2, name: 'Server Two' }));

    const summary = await runScan();
    expect(summary).toEqual({ scanned: 2, ingested: 2, skipped: 0, pruned: 0, errors: 0 });
    expect(countAllServers(ctx.db)).toBe(2);

    const res = await ctx.app.request('/servers');
    const body = (await res.json()) as { items: Array<{ id: string }> };
    expect(body.items.map((item) => item.id)).toEqual(['1', '2']);
  });

  it('skips already-ingested zips on subsequent scans', async () => {
    placeZip('1.zip', makeServerZip({ id: 1, name: 'Server One' }));

    const first = await runScan();
    expect(first.ingested).toBe(1);

    const second = await runScan();
    expect(second).toEqual({ scanned: 1, ingested: 0, skipped: 1, pruned: 0, errors: 0 });
    expect(countAllServers(ctx.db)).toBe(1);
  });

  it('prunes rows whose zip has been deleted', async () => {
    placeZip('1.zip', makeServerZip({ id: 1, name: 'Server One' }));
    placeZip('2.zip', makeServerZip({ id: 2, name: 'Server Two' }));
    await runScan();

    rmSync(path.join(ctx.config.REPO_SERVER_ZIPS_DIR, '2.zip'));

    const summary = await runScan();
    expect(summary).toEqual({ scanned: 1, ingested: 0, skipped: 1, pruned: 1, errors: 0 });
    expect(countAllServers(ctx.db)).toBe(1);
    expect(getServerById(ctx.db, '2')).toBeUndefined();
    expect(getServerById(ctx.db, '1')).toBeDefined();
  });

  it('skips an invalid zip without pruning an unrelated valid row', async () => {
    placeZip('1.zip', makeServerZip({ id: 1, name: 'Server One' }));
    placeZip('broken.zip', makeZip({ 'readme.txt': 'no manifest here' }));

    const summary = await runScan();
    expect(summary).toEqual({ scanned: 2, ingested: 1, skipped: 0, pruned: 0, errors: 1 });
    expect(getServerById(ctx.db, '1')).toBeDefined();
    expect(getServerById(ctx.db, 'broken')).toBeUndefined();
  });

  it('renames a zip to match its manifest id', async () => {
    placeZip('wrong-name.zip', makeServerZip({ id: 9, name: 'Server Nine' }));

    const summary = await runScan();
    expect(summary.ingested).toBe(1);
    expect(existsSync(path.join(ctx.config.REPO_SERVER_ZIPS_DIR, 'wrong-name.zip'))).toBe(false);
    expect(existsSync(path.join(ctx.config.REPO_SERVER_ZIPS_DIR, '9.zip'))).toBe(true);
    expect(getServerById(ctx.db, '9')).toBeDefined();
  });

  it('ignores files that do not match the zip naming pattern', async () => {
    placeZip('notes.txt', makeServerZip({ id: 1, name: 'Server One' }));
    placeZip('archive.zip.bak', makeServerZip({ id: 2, name: 'Server Two' }));

    const summary = await runScan();
    expect(summary.scanned).toBe(0);
    expect(countAllServers(ctx.db)).toBe(0);
  });
});
