import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { strToU8, Zip, ZipDeflate } from 'fflate';
import { createTestContext, type TestContext, uploadForm } from './helpers/app';
import { makeGameZip, makeZip, manifestJson, PNG_BYTES } from './helpers/zip';

describe('upload and zip extraction limits', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  async function upload(zip: Uint8Array) {
    return ctx.app.request('/games', { method: 'POST', body: uploadForm(zip) });
  }

  function concatChunks(chunks: Uint8Array[]): Uint8Array {
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  /**
   * Build a zip with two manifest.json entries. fflate's record-based zipSync
   * cannot express duplicate keys, so the streaming Zip API is used instead.
   */
  function makeDuplicateManifestZip(): Uint8Array {
    const chunks: Uint8Array[] = [];
    const zip = new Zip((err, data) => {
      if (!err) chunks.push(data);
    });
    for (const name of ['First', 'Second']) {
      const entry = new ZipDeflate('manifest.json', { level: 0 });
      zip.add(entry);
      entry.push(strToU8(manifestJson({ id: 'game-1', name })), true);
    }
    zip.end();
    return concatChunks(chunks);
  }

  it('rejects an upload larger than REPO_MAX_UPLOAD_BYTES', async () => {
    ctx.cleanup();
    ctx = createTestContext({ REPO_MAX_UPLOAD_BYTES: 256 });

    // A valid zip that is comfortably larger than the configured cap.
    const zip = makeGameZip({ id: 'game-1', name: 'Test Game' }, { 'icon.png': PNG_BYTES });
    expect(zip.length).toBeGreaterThan(256);

    const res = await upload(zip);
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a zip whose decompressed image entry exceeds the per-entry cap', async () => {
    ctx.cleanup();
    ctx = createTestContext({ REPO_ZIP_MAX_ENTRY_BYTES: 1024 * 1024 });

    // 4 MiB of zeros compresses to a tiny archive but expands past the cap.
    const bigImage = new Uint8Array(4 * 1024 * 1024);
    const zip = makeGameZip({ id: 'game-1', name: 'Test Game' }, { 'big.png': bigImage });
    expect(zip.length).toBeLessThan(1024 * 1024);

    const res = await upload(zip);
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a zip with more extracted entries than the configured cap', async () => {
    ctx.cleanup();
    ctx = createTestContext({ REPO_ZIP_MAX_ENTRIES: 2 });

    const zip = makeGameZip(
      { id: 'game-1', name: 'Test Game' },
      {
        'a.png': PNG_BYTES,
        'b.png': PNG_BYTES,
        'c.png': PNG_BYTES,
      },
    );

    const res = await upload(zip);
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('still accepts a normal export under the default limits', async () => {
    const zip = makeGameZip({ id: 'game-1', name: 'Test Game' }, { 'icon.png': PNG_BYTES });
    const res = await upload(zip);
    expect(res.status).toBe(201);
  });

  it('rejects a manifest whose decompressed size exceeds the total cap', async () => {
    ctx.cleanup();
    // Keep the entry cap generous but the total cap tiny so only the total is hit.
    ctx = createTestContext({
      REPO_ZIP_MAX_ENTRY_BYTES: 1024 * 1024,
      REPO_ZIP_MAX_TOTAL_BYTES: 64,
    });

    const zip = makeZip({ 'manifest.json': manifestJson({ id: 'game-1', name: 'Test Game' }) });
    const res = await upload(zip);
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('accepts an entry exactly at the per-entry cap', async () => {
    ctx.cleanup();
    // The manifest is comfortably smaller than the cap, so only the image sits
    // on the boundary.
    ctx = createTestContext({ REPO_ZIP_MAX_ENTRY_BYTES: 2048 });

    const zip = makeGameZip({ id: 'game-1', name: 'Test Game' }, {
      'icon.png': new Uint8Array(2048),
    });
    const res = await upload(zip);
    expect(res.status).toBe(201);
  });

  it('rejects an entry one byte over the per-entry cap', async () => {
    ctx.cleanup();
    ctx = createTestContext({ REPO_ZIP_MAX_ENTRY_BYTES: 2048 });

    const zip = makeGameZip({ id: 'game-1', name: 'Test Game' }, {
      'icon.png': new Uint8Array(2049),
    });
    const res = await upload(zip);
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('accepts exactly the configured number of central-directory records', async () => {
    ctx.cleanup();
    // The manifest and two images count, including metadata/ignored records.
    ctx = createTestContext({ REPO_ZIP_MAX_ENTRIES: 3 });

    const zip = makeGameZip(
      { id: 'game-1', name: 'Test Game' },
      { 'a.png': PNG_BYTES, 'b.png': PNG_BYTES },
    );
    const res = await upload(zip);
    expect(res.status).toBe(201);
  });

  it('rejects a zip with duplicate manifest.json entries', async () => {
    const res = await upload(makeDuplicateManifestZip());
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.code).toBe('VALIDATION_ERROR');
  });
});
