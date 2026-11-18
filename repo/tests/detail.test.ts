import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  createTestContext,
  PUBLIC_URL,
  TestContext,
  uploadForm,
} from './helpers/app';
import { GIF_BYTES, JPG_BYTES, makeGameZip, PNG_BYTES, WEBP_BYTES } from './helpers/zip';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('GET /games/:id', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  async function upload(zip: Uint8Array) {
    return ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(zip),
    });
  }

  it('returns 404 for an unknown id', async () => {
    const res = await ctx.app.request('/games/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Game not found', code: 'NOT_FOUND' });
  });

  it('preserves explicit platforms and defaults legacy manifests in detail and summaries', async () => {
    for (const platform of ['steam', 'archive', undefined]) {
      const id = `platform-${platform ?? 'legacy'}`;
      const response = await upload(makeGameZip({ id, name: id, type: 'rpg', ...(platform ? { platform } : {}) }));
      expect(response.status).toBe(201);
      const detail = await ctx.app.request(`/games/${id}`);
      const game = await detail.json() as { platform: string };
      expect(game.platform).toBe(platform ?? 'archive');
    }
    const list = await ctx.app.request('/games');
    const body = await list.json() as { items: { id: string; platform: string }[] };
    expect(body.items.find((game) => game.id === 'platform-steam')?.platform).toBe('steam');
    expect(body.items.find((game) => game.id === 'platform-legacy')?.platform).toBe('archive');
  });

  it('preserves manifest fields, including extras, and adds size and sha256', async () => {
    const zip = makeGameZip(
      {
        id: 'game-1',
        name: 'Detailed Game',
        type: 'rpg',
        status: 'Published',
        description: 'A detailed description',
        needsKey: true,
        icon: 'images/icon.png',
        logo: 'images/logo.png',
        headerImage: 'images/header.png',
        imageCard: 'images/card.png',
        heroImage: 'images/hero.png',
        executable: 'run.sh',
        executables: ['run.sh', 'run.exe'],
        steamAppId: '123',
        rawgId: '456',
        steamGridDbId: '789',
        customField: 'kept verbatim',
        nested: { answer: 42 },
      },
      {
        'icon.png': PNG_BYTES,
        'logo.png': JPG_BYTES,
        'header.png': WEBP_BYTES,
        'card.png': GIF_BYTES,
        'hero.png': PNG_BYTES,
      },
    );

    const uploaded = await upload(zip);
    expect(uploaded.status).toBe(201);

    const res = await ctx.app.request('/games/game-1');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;

    expect(body.id).toBe('game-1');
    expect(body.name).toBe('Detailed Game');
    expect(body.type).toBe('rpg');
    expect(body.status).toBe('Published');
    expect(body.description).toBe('A detailed description');
    expect(body.needsKey).toBe(true);
    expect(body.executable).toBe('run.sh');
    expect(body.executables).toEqual(['run.sh', 'run.exe']);
    expect(body.steamAppId).toBe('123');
    expect(body.rawgId).toBe('456');
    expect(body.steamGridDbId).toBe('789');
    expect(body.downloadUrl).toBe(`${PUBLIC_URL}/games/game-1/download`);
    expect(body.customField).toBe('kept verbatim');
    expect(body.nested).toEqual({ answer: 42 });

    expect(body.size).toBe(zip.length);
    expect(body.sha256).toBe(sha256(zip));
  });

  it('rewrites every image field to an absolute URL', async () => {
    const zip = makeGameZip({
      id: 'game-1',
      icon: 'images/icon.png',
      logo: 'images/logo.png',
      headerImage: 'images/header.png',
      imageCard: 'images/card.png',
      heroImage: 'images/hero.png',
    });
    await upload(zip);

    const res = await ctx.app.request('/games/game-1');
    const body = (await res.json()) as Record<string, unknown>;

    for (const field of ['icon', 'logo', 'headerImage', 'imageCard', 'heroImage']) {
      const filename = field === 'icon' ? 'icon' : field === 'logo' ? 'logo' : field === 'headerImage' ? 'header' : field === 'imageCard' ? 'card' : 'hero';
      expect(body[field]).toBe(`${PUBLIC_URL}/games/game-1/images/${filename}.png`);
    }
  });

  it('preserves absolute image URLs from the manifest', async () => {
    const zip = makeGameZip({
      id: 'game-1',
      icon: 'https://cdn.example.com/icon.png',
      logo: null,
    });
    await upload(zip);

    const res = await ctx.app.request('/games/game-1');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.icon).toBe('https://cdn.example.com/icon.png');
    expect(body.logo).toBeNull();
  });

  it('overwrites a manifest-provided downloadUrl but leaves the raw manifest intact', async () => {
    const zip = makeGameZip({
      id: 'game-1',
      name: 'Downloaded Game',
      downloadUrl: 'https://evil.example.com/game-1/download',
    });
    const uploaded = await upload(zip);
    expect(uploaded.status).toBe(201);

    const res = await ctx.app.request('/games/game-1');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.downloadUrl).toBe(`${PUBLIC_URL}/games/game-1/download`);

    const manifestRes = await ctx.app.request('/games/game-1/manifest');
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as Record<string, unknown>;
    expect(manifest.downloadUrl).toBe('https://evil.example.com/game-1/download');
  });
});
