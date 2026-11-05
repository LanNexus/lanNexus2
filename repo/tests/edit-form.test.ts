import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { getGameById } from '@/db/games.repository';
import { MAX_FORM_BODY_BYTES, parseEditForm } from '@/shared/edit-form';
import { MAX_ICON_BYTES } from '@/shared/image-upload';
import {
  createTestContext,
  TestContext,
  updateForm,
  uploadForm,
} from './helpers/app';
import { makeGameZip, PNG_BYTES } from './helpers/zip';

function multipartRequest(form: FormData): Request {
  return new Request('http://localhost/games/game-1', { method: 'POST', body: form });
}

function buildRawMultipart(parts: string[], boundary: string): Uint8Array {
  const sep = `--${boundary}`;
  const body = parts.map((part) => [sep, part].join('\r\n')).join('\r\n');
  return new TextEncoder().encode(`${body}\r\n${sep}--\r\n`);
}

function rawMultipartRequest(parts: string[], boundary: string): Request {
  return new Request('http://localhost/games/game-1', {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: buildRawMultipart(parts, boundary),
  });
}

describe('parseEditForm', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(tmpdir(), 'edit-form-test-'));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses the name and streams the icon into the upload directory', async () => {
    const form = new FormData();
    form.append('name', 'New Name');
    form.append('icon', new Blob([PNG_BYTES], { type: 'image/png' }), 'icon.png');

    const parsed = await parseEditForm(multipartRequest(form), tmpDir);
    try {
      expect(parsed.name).toBe('New Name');
      expect(parsed.uploadDir.startsWith(tmpDir)).toBe(true);
      expect(existsSync(parsed.uploadDir)).toBe(true);
      expect(parsed.iconPath).toBeDefined();

      const bytes = new Uint8Array(await Bun.file(String(parsed.iconPath)).arrayBuffer());
      expect(Buffer.from(bytes).equals(Buffer.from(PNG_BYTES))).toBe(true);
    } finally {
      await rm(parsed.uploadDir, { recursive: true, force: true });
    }
  });

  it('rejects a non-multipart request without creating an upload directory', async () => {
    const request = new Request('http://localhost/games/game-1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });

    await expect(parseEditForm(request, tmpDir)).rejects.toThrow('Expected multipart/form-data');
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('rejects a multipart content type without a boundary', async () => {
    const request = new Request('http://localhost/games/game-1', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data' },
    });

    await expect(parseEditForm(request, tmpDir)).rejects.toThrow('Invalid multipart body');
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('rejects an empty body without leaving an upload directory', async () => {
    const request = new Request('http://localhost/games/game-1', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=test' },
    });

    await expect(parseEditForm(request, tmpDir)).rejects.toThrow('Empty request body');
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('enforces the 5 MB file size limit and cleans up the partial upload', async () => {
    const form = new FormData();
    form.append('icon', new Blob([new Uint8Array(MAX_ICON_BYTES + 1)]), 'big.png');

    await expect(parseEditForm(multipartRequest(form), tmpDir)).rejects.toThrow(
      'Icon must be 5 MB or less',
    );
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('passes long fields through without stalling below the body ceiling', async () => {
    for (const length of [5000, 100_000]) {
      const form = new FormData();
      form.append('name', 'x'.repeat(length));

      const parsed = await parseEditForm(multipartRequest(form), tmpDir);
      try {
        expect(parsed.name ?? '').toHaveLength(length);
      } finally {
        await rm(parsed.uploadDir, { recursive: true, force: true });
      }
    }
  });

  it('aborts an icon far above the limit instead of hanging', async () => {
    const form = new FormData();
    form.append('icon', new Blob([new Uint8Array(MAX_ICON_BYTES + 256 * 1024)]), 'big.png');

    await expect(parseEditForm(multipartRequest(form), tmpDir)).rejects.toThrow(
      'Icon must be 5 MB or less',
    );
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('rejects a total body above the ceiling instead of hanging', async () => {
    const form = new FormData();
    form.append('name', 'x'.repeat(MAX_FORM_BODY_BYTES));

    await expect(parseEditForm(multipartRequest(form), tmpDir)).rejects.toThrow(
      'Request body is too large',
    );
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('enforces the two-field limit and cleans up', async () => {
    const form = new FormData();
    form.append('name', 'One');
    form.append('other', 'Two');
    form.append('extra', 'Three');

    await expect(parseEditForm(multipartRequest(form), tmpDir)).rejects.toThrow(
      'Too many form fields',
    );
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('enforces the single-file limit and cleans up', async () => {
    const form = new FormData();
    form.append('icon', new Blob([PNG_BYTES]), 'a.png');
    form.append('icon', new Blob([PNG_BYTES]), 'b.png');

    await expect(parseEditForm(multipartRequest(form), tmpDir)).rejects.toThrow('Too many files');
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('enforces the ten-part limit and cleans up', async () => {
    const boundary = '----edit-form-boundary';
    // Parts without a content-disposition are skipped by the parser but still
    // count toward the parts limit.
    const parts = Array.from({ length: 11 }, () => 'Content-Type: text/plain\r\n\r\nx');

    await expect(parseEditForm(rawMultipartRequest(parts, boundary), tmpDir)).rejects.toThrow(
      'Too many form parts',
    );
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('ignores a file part that is not named "icon"', async () => {
    const form = new FormData();
    form.append('name', 'New Name');
    form.append('other', new Blob([PNG_BYTES]), 'icon.png');

    const parsed = await parseEditForm(multipartRequest(form), tmpDir);
    try {
      expect(parsed.name).toBe('New Name');
      expect(parsed.iconPath).toBeUndefined();
      expect(readdirSync(parsed.uploadDir)).toEqual([]);
    } finally {
      await rm(parsed.uploadDir, { recursive: true, force: true });
    }
  });

  it('keeps the first duplicate name field', async () => {
    const form = new FormData();
    form.append('name', 'First');
    form.append('name', 'Second');

    const parsed = await parseEditForm(multipartRequest(form), tmpDir);
    try {
      expect(parsed.name).toBe('First');
    } finally {
      await rm(parsed.uploadDir, { recursive: true, force: true });
    }
  });
});

describe('POST /games/:id form limits and temp cleanup', () => {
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

  function submit(id: string, form: FormData) {
    return ctx.app.request(`/games/${id}`, { method: 'POST', body: form });
  }

  it('rejects two icon file parts without changing the game', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const form = new FormData();
    form.append('name', 'New Name');
    form.append('icon', new Blob([PNG_BYTES]), 'a.png');
    form.append('icon', new Blob([PNG_BYTES]), 'b.png');

    const res = await submit('game-1', form);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Too many files');

    expect(getGameById(ctx.db, 'game-1')?.name).toBe('Old Name');
    expect(readdirSync(ctx.config.REPO_TMP_DIR)).toEqual([]);
  });

  it('rejects a body with more than ten parts', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const boundary = '----edit-form-boundary';
    const parts = Array.from({ length: 11 }, () => 'Content-Type: text/plain\r\n\r\nx');
    const res = await ctx.app.request('/games/game-1', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: buildRawMultipart(parts, boundary),
    });

    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Too many form parts');
    expect(getGameById(ctx.db, 'game-1')?.name).toBe('Old Name');
  });

  it('leaves no temp upload directories after success or validation failure', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const ok = await submit('game-1', updateForm('Beta', PNG_BYTES));
    expect(ok.status).toBe(303);
    expect(readdirSync(ctx.config.REPO_TMP_DIR)).toEqual([]);

    const bad = await submit('game-1', updateForm(''));
    expect(bad.status).toBe(400);
    expect(readdirSync(ctx.config.REPO_TMP_DIR)).toEqual([]);
  });
});
