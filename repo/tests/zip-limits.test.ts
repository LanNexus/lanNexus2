import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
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
});
