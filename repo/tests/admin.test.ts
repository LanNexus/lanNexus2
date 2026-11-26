import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Context } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { getGameById } from '@/db/games.repository';
import { ForbiddenError } from '@/shared/errors';
import { basicCredentialsMatch } from '@/shared/auth';
import { assertSameOrigin } from '@/shared/origin';
import {
  createTestContext,
  PUBLIC_URL,
  TestContext,
  updateForm,
  uploadForm,
} from './helpers/app';
import { makeGameZip, PNG_BYTES } from './helpers/zip';

describe('Admin UI', () => {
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

  it('lists games with edit links and renders the edit form', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }, { 'icon.png': PNG_BYTES }));

    const home = await ctx.app.request('/');
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toContain('text/html');
    const homeHtml = await home.text();
    expect(homeHtml).toContain('Alpha');
    expect(homeHtml).toContain('/games/game-a/edit');

    const edit = await ctx.app.request('/games/game-a/edit');
    expect(edit.status).toBe(200);
    const editHtml = await edit.text();
    expect(editHtml).toContain('action="/games/game-a"');
    expect(editHtml).toContain('enctype="multipart/form-data"');
    expect(editHtml).toContain('name="name"');
    expect(editHtml).toContain('name="icon"');
    expect(editHtml).toContain('accept="image/png,image/jpeg,image/webp,image/gif"');
    expect(editHtml).toContain(`${PUBLIC_URL}/games/game-a/images/icon.png`);
    expect(editHtml).not.toContain('name="token"');
  });

  it('renames a game through the form and redirects', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const res = await ctx.app.request('/games/game-a', {
      method: 'POST',
      body: updateForm('Renamed'),
    });

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/games/game-a/edit?saved=1');
    expect(getGameById(ctx.db, 'game-a')?.name).toBe('Renamed');
  });

  it('uploads an icon safely and removes the previous server-stored icon', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }, { 'icon.png': PNG_BYTES }));

    const res = await ctx.app.request('/games/game-a', {
      method: 'POST',
      body: updateForm(undefined, PNG_BYTES, 'new.png'),
    });
    expect(res.status).toBe(303);

    const row = getGameById(ctx.db, 'game-a');
    expect(row?.name).toBe('Alpha');
    expect(row?.icon).toMatch(/^images\/icon-[A-Za-z0-9_-]+\.png$/);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-a', String(row?.icon).slice(7)))).toBe(
      true,
    );
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-a', 'icon.png'))).toBe(false);

    const detailRes = await ctx.app.request('/games/game-a');
    const detail = (await detailRes.json()) as Record<string, unknown>;
    expect(detail.icon).toBe(`${PUBLIC_URL}/games/game-a/images/${String(row?.icon).slice(7)}`);
  });

  it('re-renders validation errors as HTML without changing the game', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    for (const body of [updateForm(''), updateForm()]) {
      const res = await ctx.app.request('/games/game-a', { method: 'POST', body });
      expect(res.status).toBe(400);
      expect(res.headers.get('content-type')).toContain('text/html');
      const html = await res.text();
      expect(html).toContain('role="alert"');
    }
    expect(await (await ctx.app.request('/games/game-a/edit')).text()).toContain('value="Alpha"');
    expect(getGameById(ctx.db, 'game-a')?.name).toBe('Alpha');
  });

  it('returns an HTML 404 for unknown ids and sets hardening headers', async () => {
    const notFound = await ctx.app.request('/games/missing/edit');
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get('content-type')).toContain('text/html');

    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));
    for (const path of ['/', '/games/game-a/edit']) {
      const res = await ctx.app.request(path);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    }
  });
});

describe('Admin auth', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext({ REPO_AUTH_TOKEN: 'secret' });
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function basic(token: string | undefined): Record<string, string> {
    const credentials = Buffer.from(token === undefined ? 'admin:' : `admin:${token}`).toString(
      'base64',
    );
    return { authorization: `Basic ${credentials}` };
  }

  async function upload(zip: Uint8Array) {
    return ctx.app.request('/games', {
      method: 'POST',
      headers: { authorization: 'Bearer secret' },
      body: uploadForm(zip),
    });
  }

  it('protects the admin pages with Basic auth and never renders the token', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const unauthenticated = await ctx.app.request('/games/game-a/edit');
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('www-authenticate')).toContain('Basic');
    expect(await unauthenticated.text()).not.toContain('secret');

    const wrong = await ctx.app.request('/games/game-a/edit', {
      headers: basic('wrong'),
    });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).not.toContain('secret');

    const edit = await ctx.app.request('/games/game-a/edit', { headers: basic('secret') });
    expect(edit.status).toBe(200);
    const html = await edit.text();
    expect(html).not.toContain('secret');
    expect(html).not.toContain('name="token"');
  });

  it('accepts the token in the Basic username or password field', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const asUsername = Buffer.from('secret:').toString('base64');
    const asPassword = Buffer.from('admin:secret').toString('base64');

    for (const authorization of [`Basic ${asUsername}`, `Basic ${asPassword}`]) {
      const res = await ctx.app.request('/games/game-a/edit', { headers: { authorization } });
      expect(res.status).toBe(200);
    }
  });

  it('accepts a colon-containing token in either Basic field', () => {
    const token = 'se:cret';
    const expectedHash = createHash('sha256').update(token).digest();
    const wrongHash = createHash('sha256').update('wrong').digest();
    const asPassword = Buffer.from(`admin:${token}`).toString('base64');
    const asUsername = Buffer.from(`${token}:`).toString('base64');
    expect(basicCredentialsMatch(`Basic ${asPassword}`, expectedHash)).toBe(true);
    expect(basicCredentialsMatch(`Basic ${asUsername}`, expectedHash)).toBe(true);
    expect(basicCredentialsMatch(`Basic ${asPassword}`, wrongHash)).toBe(false);
  });

  it('accepts a Basic-authenticated form submission', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const res = await ctx.app.request('/games/game-a', {
      method: 'POST',
      headers: basic('secret'),
      body: updateForm('Renamed'),
    });
    expect(res.status).toBe(303);
    expect(getGameById(ctx.db, 'game-a')?.name).toBe('Renamed');
  });

  it('rejects unauthenticated form submissions without changing the game', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    for (const headers of [basic(undefined), basic('wrong')]) {
      const res = await ctx.app.request('/games/game-a', {
        method: 'POST',
        headers,
        body: updateForm('Hacked'),
      });
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain('secret');
    }
    expect(getGameById(ctx.db, 'game-a')?.name).toBe('Alpha');
  });

  it('does not echo the token in authenticated error pages', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const res = await ctx.app.request('/games/game-a', {
      method: 'POST',
      headers: basic('secret'),
      body: updateForm(''),
    });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain('Name is required');
    expect(html).not.toContain('secret');
  });
});

describe('assertSameOrigin', () => {
  function contextWithHeaders(headers: Record<string, string>): Context {
    return {
      req: { header: (name: string) => headers[name.toLowerCase()] },
    } as unknown as Context;
  }

  const expected = 'lannexus.local:4000';

  it('allows requests without an Origin header', () => {
    expect(() =>
      assertSameOrigin(contextWithHeaders({ host: 'repo.local:4000' }), expected),
    ).not.toThrow();
  });

  it('rejects an Origin when Host is absent', () => {
    expect(() =>
      assertSameOrigin(contextWithHeaders({ origin: 'http://repo.local:4000' }), expected),
    ).toThrow(ForbiddenError);
  });

  it('allows a matching Origin and Host', () => {
    expect(() =>
      assertSameOrigin(
        contextWithHeaders({ origin: 'http://lannexus.local:4000', host: 'lannexus.local:4000' }),
        expected,
      ),
    ).not.toThrow();
  });

  it('allows LAN hosts different from the configured public host', () => {
    for (const host of ['192.168.1.5:4000', '10.0.0.2', 'localhost:4000', '[::1]:4000']) {
      expect(() =>
        assertSameOrigin(contextWithHeaders({ origin: `http://${host}`, host }), expected),
      ).not.toThrow();
    }
  });

  it('normalizes case, trailing dots, and host ports', () => {
    expect(() =>
      assertSameOrigin(
        contextWithHeaders({ origin: 'https://LANNEXUS.local.:443', host: 'lannexus.local:443' }),
        'https://lannexus.local:443',
      ),
    ).not.toThrow();
  });

  it('does not conflate explicit default ports across schemes', () => {
    expect(() =>
      assertSameOrigin(
        contextWithHeaders({ origin: 'http://host.test:443', host: 'host.test:443' }),
        'http://host.test:80',
      ),
    ).toThrow(ForbiddenError);
  });

  it('rejects mismatched or non-LAN public hosts', () => {
    expect(() =>
      assertSameOrigin(
        contextWithHeaders({ origin: 'https://evil.example', host: 'repo.local:4000' }),
        expected,
      ),
    ).toThrow(ForbiddenError);

    expect(() =>
      assertSameOrigin(
        contextWithHeaders({ origin: 'https://evil.example', host: 'evil.example' }),
        expected,
      ),
    ).toThrow(ForbiddenError);

    expect(() =>
      assertSameOrigin(contextWithHeaders({ origin: 'null', host: 'repo.local:4000' }), expected),
    ).toThrow(ForbiddenError);
  });
});
