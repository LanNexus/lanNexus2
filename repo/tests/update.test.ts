import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { getGameById } from '@/db/games.repository';
import { parseManifest } from '@/ingest/manifest';
import { createTestContext, PUBLIC_URL, TestContext, uploadForm } from './helpers/app';
import { makeGameZip, PNG_BYTES } from './helpers/zip';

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
    expect(Date.parse(after?.updated_at ?? '')).toBeGreaterThan(beforeTime);
    const afterManifestTime = Date.parse(
      String(parseManifest(after?.manifest ?? '').updatedAt ?? ''),
    );
    expect(afterManifestTime).toBeGreaterThan(beforeManifestTime);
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
