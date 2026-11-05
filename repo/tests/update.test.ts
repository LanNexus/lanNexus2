import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { getGameById } from '@/db/games.repository';
import { parseManifest } from '@/ingest/manifest';
import {
  createTestContext,
  PUBLIC_URL,
  TestContext,
  updateForm,
  uploadForm,
} from './helpers/app';
import { JPG_BYTES, makeGameZip, PNG_BYTES } from './helpers/zip';

describe('PATCH /games/:id', () => {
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

  function patch(id: string, payload: unknown, raw = false) {
    return ctx.app.request(`/games/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: raw ? String(payload) : JSON.stringify(payload),
    });
  }

  it('updates the name in the column, manifest, and every read path', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const res = await patch('game-1', { name: 'New Name' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.name).toBe('New Name');
    expect(body.downloadUrl).toBe(`${PUBLIC_URL}/games/game-1/download`);

    const row = getGameById(ctx.db, 'game-1');
    expect(row?.name).toBe('New Name');
    expect(parseManifest(row?.manifest ?? '').name).toBe('New Name');

    const listRes = await ctx.app.request('/games?search=New%20Name');
    const list = (await listRes.json()) as { items: Array<{ name: string }> };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.name).toBe('New Name');

    const manifestRes = await ctx.app.request('/games/game-1/manifest');
    const manifest = (await manifestRes.json()) as Record<string, unknown>;
    expect(manifest.name).toBe('New Name');
  });

  it('trims surrounding whitespace from the name', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const res = await patch('game-1', { name: '  Trimmed Name  ' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Record<string, unknown>).name).toBe('Trimmed Name');
    expect(getGameById(ctx.db, 'game-1')?.name).toBe('Trimmed Name');
  });

  it('leaves ingest-derived fields untouched', async () => {
    const zip = makeGameZip({ id: 'game-1', name: 'Old Name' });
    await upload(zip);
    const before = getGameById(ctx.db, 'game-1');

    await patch('game-1', { name: 'New Name' });
    const after = getGameById(ctx.db, 'game-1');

    expect(after?.sha256).toBe(before?.sha256);
    expect(after?.size).toBe(before?.size);
    expect(after?.created_at).toBe(before?.created_at);
    expect(after?.ingested_at).toBe(before?.ingested_at);
    expect(after?.type).toBe(before?.type);
  });

  it('preserves the manifest icon and its file when only the name changes', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }, { 'icon.png': PNG_BYTES }));

    const res = await patch('game-1', { name: 'New Name' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.icon).toBe(`${PUBLIC_URL}/games/game-1/images/icon.png`);

    const row = getGameById(ctx.db, 'game-1');
    expect(row?.icon).toBe('images/icon.png');
    expect(parseManifest(row?.manifest ?? '').icon).toBe('images/icon.png');
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'))).toBe(true);
  });

  it('accepts a 255-character name and trims before measuring length', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const max = 'n'.repeat(255);
    const ok = await patch('game-1', { name: max });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as Record<string, unknown>).name).toBe(max);

    const tooLong = 'n'.repeat(256);
    const bad = await patch('game-1', { name: tooLong });
    expect(bad.status).toBe(400);

    // The raw value is 258 characters, but trimming happens before the limit.
    const padded = `  ${'n'.repeat(254)}  `;
    const trimmed = await patch('game-1', { name: padded });
    expect(trimmed.status).toBe(200);
    expect(((await trimmed.json()) as Record<string, unknown>).name).toBe('n'.repeat(254));
  });

  it('rejects JSON bodies that are not objects', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    for (const payload of [null, [], 'text']) {
      const res = await patch('game-1', payload);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
    }

    expect(getGameById(ctx.db, 'game-1')?.name).toBe('Old Name');
  });

  it('advances updated_at and the manifest updatedAt', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));
    const before = getGameById(ctx.db, 'game-1');
    const beforeTime = Date.parse(before?.updated_at ?? '');
    const beforeManifestTime = Date.parse(
      String(parseManifest(before?.manifest ?? '').updatedAt ?? ''),
    );

    const res = await patch('game-1', { name: 'New Name' });
    expect(res.status).toBe(200);

    const after = getGameById(ctx.db, 'game-1');
    expect(Date.parse(after?.updated_at ?? '')).toBeGreaterThanOrEqual(beforeTime);
    const afterManifestTime = Date.parse(
      String(parseManifest(after?.manifest ?? '').updatedAt ?? ''),
    );
    expect(afterManifestTime).toBeGreaterThanOrEqual(beforeManifestTime);
  });

  it('rejects a missing, empty, or overlong name', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    for (const payload of [{}, { name: '' }, { name: '   ' }, { name: 'x'.repeat(256) }]) {
      const res = await patch('game-1', payload);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    }

    expect(getGameById(ctx.db, 'game-1')?.name).toBe('Old Name');
  });

  it('rejects malformed JSON', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const res = await patch('game-1', '{not json', true);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('returns 404 for an unknown or invalid id', async () => {
    const missing = await patch('missing', { name: 'New Name' });
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { code: string }).code).toBe('NOT_FOUND');

    const invalid = await patch('bad.id', { name: 'New Name' });
    expect(invalid.status).toBe(404);
  });
});

describe('POST /games/:id (admin form)', () => {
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

  it('renames via multipart and redirects to the edit page', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const res = await submit('game-1', updateForm('Renamed'));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/games/game-1/edit?saved=1');

    const row = getGameById(ctx.db, 'game-1');
    expect(row?.name).toBe('Renamed');
    expect(parseManifest(row?.manifest ?? '').name).toBe('Renamed');
  });

  it('stores an uploaded icon safely and updates both representations', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Game One' }, { 'icon.png': PNG_BYTES }));

    const res = await submit(
      'game-1',
      updateForm(undefined, JPG_BYTES, 'photo.jpg', 'image/jpeg'),
    );
    expect(res.status).toBe(303);

    const row = getGameById(ctx.db, 'game-1');
    expect(row?.name).toBe('Game One');
    expect(row?.icon).toMatch(/^images\/icon-[A-Za-z0-9_-]+\.jpg$/);

    const filename = String(row?.icon).slice('images/'.length);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', filename))).toBe(true);
    expect(parseManifest(row?.manifest ?? '').icon).toBe(row?.icon);

    const detailRes = await ctx.app.request('/games/game-1');
    const detail = (await detailRes.json()) as Record<string, unknown>;
    expect(detail.icon).toBe(`${PUBLIC_URL}/games/game-1/images/${filename}`);

    const manifestRes = await ctx.app.request('/games/game-1/manifest');
    const rawManifest = (await manifestRes.json()) as Record<string, unknown>;
    expect(rawManifest.name).toBe('Game One');
    expect(rawManifest.icon).toBe(row?.icon);
  });

  it('serves the newly uploaded icon', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Game One' }, { 'icon.png': PNG_BYTES }));
    await submit('game-1', updateForm(undefined, PNG_BYTES, 'new.png', 'image/png'));

    const row = getGameById(ctx.db, 'game-1');
    const filename = String(row?.icon).slice('images/'.length);
    const res = await ctx.app.request(`/games/game-1/images/${filename}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
  });

  it('removes the previous icon file when nothing references it', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Game One' }, { 'icon.png': PNG_BYTES }));
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'))).toBe(true);

    const res = await submit('game-1', updateForm(undefined, PNG_BYTES, 'new.png'));
    expect(res.status).toBe(303);

    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'))).toBe(false);
  });

  it('keeps the previous icon when another image field still references it', async () => {
    await upload(
      makeGameZip(
        { id: 'game-1', name: 'Game One', icon: 'images/icon.png', logo: 'images/icon.png' },
        { 'icon.png': PNG_BYTES },
      ),
    );

    const res = await submit('game-1', updateForm(undefined, PNG_BYTES, 'new.png'));
    expect(res.status).toBe(303);

    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'))).toBe(true);
  });

  it('preserves the manifest icon and its file when only the name changes', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Game One' }, { 'icon.png': PNG_BYTES }));

    const res = await submit('game-1', updateForm('Renamed'));
    expect(res.status).toBe(303);

    const row = getGameById(ctx.db, 'game-1');
    expect(row?.name).toBe('Renamed');
    expect(row?.icon).toBe('images/icon.png');
    expect(parseManifest(row?.manifest ?? '').icon).toBe('images/icon.png');
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'))).toBe(true);
  });

  it('applies a name change and an icon replacement in one submission', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Game One' }, { 'icon.png': PNG_BYTES }));

    const res = await submit(
      'game-1',
      updateForm('Renamed', JPG_BYTES, 'photo.jpg', 'image/jpeg'),
    );
    expect(res.status).toBe(303);

    const row = getGameById(ctx.db, 'game-1');
    expect(row?.name).toBe('Renamed');
    expect(row?.icon).toMatch(/^images\/icon-[A-Za-z0-9_-]+\.jpg$/);

    const manifest = parseManifest(row?.manifest ?? '');
    expect(manifest.name).toBe('Renamed');
    expect(manifest.icon).toBe(row?.icon);
    const filename = String(row?.icon).slice('images/'.length);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', filename))).toBe(true);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'icon.png'))).toBe(false);
  });

  it('keeps the previous icon referenced by a nested passthrough field', async () => {
    await upload(
      makeGameZip(
        {
          id: 'game-1',
          name: 'Game One',
          icon: 'images/old.png',
          gallery: { items: [{ url: 'images/old.png' }] },
          screenshots: ['images/old.png'],
        },
        { 'old.png': PNG_BYTES },
      ),
    );

    const res = await submit('game-1', updateForm(undefined, PNG_BYTES, 'new.png'));
    expect(res.status).toBe(303);

    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'old.png'))).toBe(true);
  });

  it('rejects a whitespace-only name without staging an icon', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const res = await submit('game-1', updateForm('   ', PNG_BYTES, 'new.png'));
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Name is required');

    expect(getGameById(ctx.db, 'game-1')?.name).toBe('Old Name');
    expect(readdirSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1'))).toEqual([]);
  });

  it('rejects an empty name and leaves the game unchanged', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const res = await submit('game-1', updateForm(''));
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('Name is required');
    expect(getGameById(ctx.db, 'game-1')?.name).toBe('Old Name');
  });

  it('rejects a submission with no fields', async () => {
    await upload(makeGameZip({ id: 'game-1', name: 'Old Name' }));

    const res = await submit('game-1', updateForm());
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('Nothing to update');
  });

  it('returns an HTML 404 for an unknown or invalid id', async () => {
    const missing = await submit('missing', updateForm('Name'));
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toContain('text/html');

    const invalid = await submit('bad.id', updateForm('Name'));
    expect(invalid.status).toBe(404);
    expect(invalid.headers.get('content-type')).toContain('text/html');
  });
});
