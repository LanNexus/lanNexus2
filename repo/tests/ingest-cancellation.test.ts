import { describe, expect, it } from 'bun:test';
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { watch } from 'node:fs';
import path from 'node:path';
import { createIngestService } from '@/ingest/ingest.service';
import { createServerIngestService } from '@/ingest/servers-ingest';
import { acquireIngest } from '@/ingest/admission';
import { hashFile } from '@/ingest/hash';
import { extractImages } from '@/ingest/zip';
import { stageUpload } from '@/ingest/stage-upload';
import { createTestContext, uploadForm } from './helpers/app';
import { makeGameZip, makeServerZip, makeZip } from './helpers/zip';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('post-parse ingest cancellation', () => {
  for (const kind of ['game', 'server'] as const) {
    it(`does not commit a cancelled ${kind} upload queued behind its mutex`, async () => {
      const ctx = createTestContext();
      const service = kind === 'game'
        ? createIngestService({ config: ctx.config, db: ctx.db })
        : createServerIngestService({ config: ctx.config, db: ctx.db });
      const id = kind === 'game' ? 'cancel-game' : '42';
      const zipDir = kind === 'game' ? ctx.config.REPO_ZIPS_DIR : ctx.config.REPO_SERVER_ZIPS_DIR;
      const make = (name: string) => kind === 'game'
        ? makeGameZip({ id, name }) : makeServerZip({ id: 42, name });
      const upload = (zip: Uint8Array, signal?: AbortSignal) => service.upload(new Request('http://test', {
        method: 'POST', body: uploadForm(zip), signal,
      }));
      const gate = deferred();
      let held: Promise<void> | undefined;
      let pending: Promise<unknown> | undefined;
      try {
        await upload(make('Original'));
        const original = await Bun.file(path.join(zipDir, `${id}.zip`)).bytes();
        const locked = deferred();
        held = service.runExclusive(id, async () => { locked.resolve(); await gate.promise; });
        await locked.promise;
        const queued = deferred();
        const runExclusive = service.runExclusive.bind(service);
        service.runExclusive = <T>(key: string, fn: () => Promise<T>) => {
          queued.resolve();
          return runExclusive(key, fn);
        };
        const abort = new AbortController();
        const reason = new Error('Transfer deadline exceeded after parsing');
        pending = upload(make('Must not commit'), abort.signal);
        pending.catch(() => undefined);
        await queued.promise; // Body, hash and manifest parsing have completed.
        abort.abort(reason);
        gate.resolve();
        await expect(pending).rejects.toBe(reason);
        await held;
        expect(await readdir(ctx.config.REPO_TMP_DIR)).toEqual([]);
        expect((await readdir(zipDir)).sort()).toEqual(['.revisions', `${id}.zip`]);
        expect(await Bun.file(path.join(zipDir, `${id}.zip`)).bytes()).toEqual(original);
        const table = kind === 'game' ? 'games' : 'servers';
        expect(ctx.db.query(`SELECT name FROM ${table} WHERE id = ?`).get(id)).toEqual({ name: 'Original' });
        expect((await readdir(ctx.config.REPO_IMAGES_DIR)).some((name) => name.startsWith('.'))).toBe(false);
        // Both admission slots must have been released before upload settles.
        const releaseOne = acquireIngest();
        const releaseTwo = acquireIngest();
        releaseTwo();
        releaseOne();
      } finally {
        gate.resolve();
        await pending?.catch(() => undefined);
        await held;
        ctx.cleanup();
      }
    });
  }

  it('actively interrupts hashing and preserves the cancellation reason', async () => {
    const ctx = createTestContext();
    const source = path.join(ctx.dir, 'hash-source');
    try {
      const file = await open(source, 'w');
      await file.truncate(1024 ** 3);
      await file.close();
      const abort = new AbortController();
      const reason = new Error('hash cancelled');
      const result = hashFile(source, abort.signal);
      const timer = setTimeout(() => abort.abort(reason), 1);
      try {
        await expect(result).rejects.toBe(reason);
      } finally {
        clearTimeout(timer);
      }
      await rm(source); // The read pipeline has closed before rejection.
    } finally {
      ctx.cleanup();
    }
  });

  it('closes an active ZIP image writer before rejecting cancellation', async () => {
    const ctx = createTestContext();
    const output = path.join(ctx.dir, 'extract');
    await mkdir(output);
    const abort = new AbortController();
    const reason = new Error('extraction cancelled');
    const observer = watch(output, () => abort.abort(reason));
    try {
      const source = path.join(ctx.dir, 'images.zip');
      await Bun.write(source, makeZip({ 'images/large.png': new Uint8Array(64 * 1024 ** 2) }));
      await expect(extractImages(source, output, undefined, abort.signal)).rejects.toBe(reason);
      const size = (await stat(path.join(output, 'large.png'))).size;
      await Bun.sleep(20);
      expect((await stat(path.join(output, 'large.png'))).size).toBe(size);
      await rm(output, { recursive: true });
    } finally {
      observer.close();
      ctx.cleanup();
    }
  });

  it('cancels a staging copy without consuming scanner-owned source files', async () => {
    const ctx = createTestContext();
    const output = path.join(ctx.dir, 'stage');
    await mkdir(output);
    const source = path.join(ctx.dir, 'scanner.zip');
    const destination = path.join(output, 'copy.zip');
    const abort = new AbortController();
    const reason = new Error('copy cancelled');
    const observer = watch(output, () => abort.abort(reason));
    try {
      const file = await open(source, 'w');
      await file.truncate(64 * 1024 ** 2);
      await file.close();
      await expect(stageUpload(source, destination, false, abort.signal)).rejects.toBe(reason);
      expect((await stat(source)).size).toBe(64 * 1024 ** 2);
      const size = (await stat(destination)).size;
      await Bun.sleep(20);
      expect((await stat(destination)).size).toBe(size);
      await rm(destination);
    } finally {
      observer.close();
      ctx.cleanup();
    }
  });
});
