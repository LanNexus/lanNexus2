import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { getGameById } from '@/db/games.repository';
import { MAX_ICON_BYTES, parseIconFile } from '@/shared/image-upload';
import { isSafeImageName } from '@/shared/images';
import {
  createTestContext,
  TestContext,
  updateForm,
  uploadForm,
} from './helpers/app';
import { GIF_BYTES, JPG_BYTES, makeGameZip, PNG_BYTES } from './helpers/zip';

const WEBP_HEADER = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

describe('parseIconFile', () => {
  it('accepts PNG, JPG, GIF, and WebP by magic bytes', async () => {
    const cases: Array<[Uint8Array, string]> = [
      [PNG_BYTES, '.png'],
      [JPG_BYTES, '.jpg'],
      [GIF_BYTES, '.gif'],
      [WEBP_HEADER, '.webp'],
    ];

    for (const [bytes, extension] of cases) {
      const icon = await parseIconFile(new Blob([bytes]));
      expect(icon.extension).toBe(extension);
      expect(icon.mimeType).toBeTruthy();
      expect(isSafeImageName(icon.filename)).toBe(true);
      expect(icon.filename.endsWith(extension)).toBe(true);
    }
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

describe('icon upload hardening', () => {
  let ctx: TestContext;

  function imageEntries(id: string): string[] {
    try {
      return readdirSync(path.join(ctx.config.REPO_IMAGES_DIR, id));
    } catch {
      return [];
    }
  }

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

  it('ignores the client filename and stores only inside the game directory', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const res = await submit(
      'game-a',
      updateForm('Beta', PNG_BYTES, '../../evil.png', 'image/png'),
    );
    expect(res.status).toBe(303);

    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'evil.png'))).toBe(false);
    expect(existsSync(path.join(ctx.dir, 'evil.png'))).toBe(false);

    const entries = readdirSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-a'));
    expect(entries.some((name) => /^icon-[A-Za-z0-9_-]+\.png$/.test(name))).toBe(true);
  });

  it('leaves no staged temp files behind after a successful upload', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));
    await submit('game-a', updateForm('Beta', PNG_BYTES));

    const entries = readdirSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-a'));
    expect(entries.some((name) => name.startsWith('.stage-'))).toBe(false);
  });

  it('rejects a non-image payload without writing files or changing the game', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const res = await submit(
      'game-a',
      updateForm('Beta', new TextEncoder().encode('definitely not an image'), 'evil.html', 'text/html'),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Icon must be a PNG, JPG, WebP or GIF image');

    expect(getGameById(ctx.db, 'game-a')?.name).toBe('Alpha');
    expect(imageEntries('game-a')).toEqual([]);
  });

  it('rejects an icon larger than 5 MB', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const res = await submit(
      'game-a',
      updateForm('Beta', new Uint8Array(MAX_ICON_BYTES + 1), 'big.png', 'image/png'),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Icon must be 5 MB or less');

    expect(getGameById(ctx.db, 'game-a')?.name).toBe('Alpha');
    expect(imageEntries('game-a')).toEqual([]);
  });

  it('rejects forms with too many fields', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const form = new FormData();
    form.append('name', 'Beta');
    form.append('extra-a', '1');
    form.append('extra-b', '2');
    const res = await submit('game-a', form);

    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Too many form fields');
    expect(getGameById(ctx.db, 'game-a')?.name).toBe('Alpha');
  });

  it('rejects a non-multipart body', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const res = await ctx.app.request('/games/game-a', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'name=Beta',
    });

    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Expected multipart/form-data');
    expect(getGameById(ctx.db, 'game-a')?.name).toBe('Alpha');
  });

  it('ignores an empty icon part while applying a name change', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }, { 'icon.png': PNG_BYTES }));
    const before = getGameById(ctx.db, 'game-a');

    const res = await submit('game-a', updateForm('Beta', new Uint8Array(0)));
    expect(res.status).toBe(303);

    const after = getGameById(ctx.db, 'game-a');
    expect(after?.name).toBe('Beta');
    expect(after?.icon).toBe(before?.icon);
  });
});
