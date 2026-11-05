import { readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { countAll } from '@/db/games.repository';
import { createTestContext, TestContext } from './helpers/app';
import { makeGameZip } from './helpers/zip';

/** Build a raw multipart body from pre-rendered parts. */
function buildMultipart(parts: string[], boundary: string): Uint8Array {
  const sep = `--${boundary}`;
  const body = parts.map((part) => [sep, part].join('\r\n')).join('\r\n');
  return new TextEncoder().encode(`${body}\r\n${sep}--\r\n`);
}

describe('multipart upload limits', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function tmpEntries(): string[] {
    try {
      return readdirSync(ctx.config.REPO_TMP_DIR);
    } catch {
      return [];
    }
  }

  it('rejects a body with two file parts', async () => {
    const form = new FormData();
    form.append('file', new Blob([makeGameZip({ id: 'game-a' })], { type: 'application/zip' }), 'a.zip');
    form.append('file', new Blob([makeGameZip({ id: 'game-b' })], { type: 'application/zip' }), 'b.zip');

    const res = await ctx.app.request('/games', {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(400);
    expect(countAll(ctx.db)).toBe(0);
    expect(tmpEntries()).toEqual([]);
  });

  it('rejects a body with more than 100 parts', async () => {
    const boundary = '----repo-test-boundary';
    // Parts without a content-disposition are skipped by the parser but still
    // count toward the parts limit.
    const parts = Array.from({ length: 101 }, () => 'Content-Type: text/plain\r\n\r\nx');

    const res = await ctx.app.request('/games', {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: buildMultipart(parts, boundary),
    });
    expect(res.status).toBe(400);
    expect(countAll(ctx.db)).toBe(0);
    expect(tmpEntries()).toEqual([]);
  });

  it('rejects a body with more than 20 fields', async () => {
    const form = new FormData();
    for (let i = 0; i < 21; i++) form.append(`field${i}`, 'value');

    const res = await ctx.app.request('/games', {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(400);
    expect(countAll(ctx.db)).toBe(0);
    expect(tmpEntries()).toEqual([]);
  });

  it('leaves no temp files behind after a rejected upload', async () => {
    const form = new FormData();
    form.append('file', new Blob([makeGameZip({ id: 'game-a' })], { type: 'application/zip' }), 'a.zip');
    form.append('file', new Blob([makeGameZip({ id: 'game-b' })], { type: 'application/zip' }), 'b.zip');

    const res = await ctx.app.request('/games', {
      method: 'POST',
      body: form,
    });
    expect(res.status).toBe(400);
    expect(tmpEntries()).toEqual([]);
  });
});
