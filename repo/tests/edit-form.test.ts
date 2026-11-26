import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { MAX_FORM_BODY_BYTES, parseEditForm } from '@/shared/edit-form';
import { MAX_ICON_BYTES, parseIconFile } from '@/shared/image-upload';
import { PNG_BYTES } from './helpers/zip';

function multipartRequest(form: FormData): Request {
  return new Request('http://localhost/games/game-1', { method: 'POST', body: form });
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
      expect(parsed.iconPath).toBeDefined();
      const bytes = new Uint8Array(await Bun.file(String(parsed.iconPath)).arrayBuffer());
      expect(bytes).toEqual(PNG_BYTES);
    } finally {
      rmSync(parsed.uploadDir, { recursive: true, force: true });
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

  it('rejects an oversized icon without hanging and cleans up', async () => {
    const form = new FormData();
    form.append('icon', new Blob([new Uint8Array(MAX_ICON_BYTES + 256 * 1024)]), 'big.png');

    await expect(parseEditForm(multipartRequest(form), tmpDir)).rejects.toThrow(
      'Icon must be 5 MB or less',
    );
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('accepts a long field below the body ceiling instead of stalling', async () => {
    const form = new FormData();
    form.append('name', 'x'.repeat(100_000));

    const parsed = await parseEditForm(multipartRequest(form), tmpDir);
    try {
      expect(parsed.name).toHaveLength(100_000);
    } finally {
      rmSync(parsed.uploadDir, { recursive: true, force: true });
    }
  });

  it('rejects a body above the ceiling before buffering it', async () => {
    const form = new FormData();
    form.append('name', 'x'.repeat(MAX_FORM_BODY_BYTES));

    await expect(parseEditForm(multipartRequest(form), tmpDir)).rejects.toThrow(
      'Request body is too large',
    );
    expect(readdirSync(tmpDir)).toEqual([]);
  });

  it('keeps the first duplicate name field', async () => {
    const form = new FormData();
    form.append('name', 'First');
    form.append('name', 'Second');

    const parsed = await parseEditForm(multipartRequest(form), tmpDir);
    try {
      expect(parsed.name).toBe('First');
    } finally {
      rmSync(parsed.uploadDir, { recursive: true, force: true });
    }
  });

  it('rejects extra fields and extra files', async () => {
    const fields = new FormData();
    fields.append('name', 'One');
    fields.append('extra-a', 'Two');
    fields.append('extra-b', 'Three');
    await expect(parseEditForm(multipartRequest(fields), tmpDir)).rejects.toThrow(
      'Too many form fields',
    );

    const files = new FormData();
    files.append('icon', new Blob([PNG_BYTES]), 'a.png');
    files.append('icon', new Blob([PNG_BYTES]), 'b.png');
    await expect(parseEditForm(multipartRequest(files), tmpDir)).rejects.toThrow(
      'Too many files',
    );

    expect(readdirSync(tmpDir)).toEqual([]);
  });
});

describe('parseIconFile', () => {
  it('accepts a sniffed PNG and generates a safe filename', async () => {
    const icon = await parseIconFile(new Blob([PNG_BYTES]));
    expect(icon.extension).toBe('.png');
    expect(icon.filename).toMatch(/^icon-[A-Za-z0-9_-]+\.png$/);
  });

  it('rejects empty, non-image, and oversized payloads', async () => {
    await expect(parseIconFile(new Blob([]))).rejects.toThrow('Icon file is empty');
    await expect(
      parseIconFile(new Blob([new TextEncoder().encode('not an image')])),
    ).rejects.toThrow('Icon must be a PNG, JPG, WebP or GIF image');
    await expect(
      parseIconFile(new Blob([new Uint8Array(MAX_ICON_BYTES + 1)])),
    ).rejects.toThrow('Icon must be 5 MB or less');
  });
});
