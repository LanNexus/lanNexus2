import type { Context } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ForbiddenError } from '@/shared/errors';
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

  it('serves an HTML home page listing games with edit links', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));
    await upload(makeGameZip({ id: 'game-b', name: 'Beta' }));

    const res = await ctx.app.request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');

    const html = await res.text();
    expect(html.toLowerCase()).toContain('<!doctype html');
    expect(html).toContain('lanNexus2');
    expect(html).toContain('Alpha');
    expect(html).toContain('Beta');
    expect(html).toContain('/games/game-a/edit');
    expect(html).toContain('/games/game-b/edit');
  });

  it('serves the edit form for a game with its current values', async () => {
    await upload(
      makeGameZip({ id: 'game-a', name: 'Alpha' }, { 'icon.png': PNG_BYTES }),
    );

    const res = await ctx.app.request('/games/game-a/edit');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');

    const html = await res.text();
    expect(html).toContain('action="/games/game-a"');
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).toContain('name="name"');
    expect(html).toContain('name="icon"');
    expect(html).toContain('accept="image/png,image/jpeg,image/webp,image/gif"');
    expect(html).toContain(`${PUBLIC_URL}/games/game-a/images/icon.png`);
  });

  it('shows a saved notice when redirected back with ?saved=1', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const res = await ctx.app.request('/games/game-a/edit?saved=1');
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/changes saved/i);
  });

  it('returns an HTML 404 for an unknown or invalid id', async () => {
    const missing = await ctx.app.request('/games/missing/edit');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toContain('text/html');
    expect(await missing.text()).toContain('Game not found');

    const invalid = await ctx.app.request('/games/bad.id/edit');
    expect(invalid.status).toBe(404);
    expect(invalid.headers.get('content-type')).toContain('text/html');
  });

  it('escapes game names on the home page and edit page', async () => {
    const xssName = '<script>alert(1)</script>';
    await upload(makeGameZip({ id: 'game-a', name: xssName }));

    const home = await (await ctx.app.request('/')).text();
    expect(home).not.toContain('<script>alert(1)</script>');
    expect(home).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const edit = await (await ctx.app.request('/games/game-a/edit')).text();
    expect(edit).not.toContain('<script>alert(1)</script>');
    expect(edit).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('escapes type, status, and absolute icon URLs on the home and edit pages', async () => {
    const evilType = '<script>type</script>';
    const evilStatus = '<img src=x onerror=alert(1)>';
    const evilIcon = 'https://cdn.example.com/icon.png" onload="alert(1)';
    await upload(
      makeGameZip({
        id: 'game-a',
        name: 'Alpha',
        type: evilType,
        status: evilStatus,
        icon: evilIcon,
      }),
    );

    const home = await (await ctx.app.request('/')).text();
    expect(home).not.toContain(evilType);
    expect(home).toContain('&lt;script&gt;type&lt;/script&gt;');
    expect(home).not.toContain(evilStatus);
    expect(home).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(home).not.toContain('onload="alert(1)');
    expect(home).toContain('&quot; onload=&quot;alert(1)');

    const edit = await (await ctx.app.request('/games/game-a/edit')).text();
    expect(edit).not.toContain('onload="alert(1)');
    expect(edit).toContain('&quot; onload=&quot;alert(1)');
  });

  it('re-renders the submitted name escaped when validation fails', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const longName = `<script>${'x'.repeat(250)}`;
    const res = await ctx.app.request('/games/game-a', {
      method: 'POST',
      body: updateForm(longName),
    });
    expect(res.status).toBe(400);

    const html = await res.text();
    expect(html).toContain('role="alert"');
    expect(html).toContain('Name must be at most 255 characters');
    expect(html).not.toContain(longName);
    expect(html).toContain('&lt;script&gt;');
  });

  it('sets hardening headers on every HTML response', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    for (const path of ['/', '/games/game-a/edit']) {
      const res = await ctx.app.request(path);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    }
  });

  it('sets hardening headers on HTML error responses', async () => {
    await upload(makeGameZip({ id: 'game-a', name: 'Alpha' }));

    const notFound = await ctx.app.request('/games/missing/edit');
    expect(notFound.status).toBe(404);
    const invalidName = await ctx.app.request('/games/game-a', {
      method: 'POST',
      body: updateForm(''),
    });
    expect(invalidName.status).toBe(400);

    for (const res of [notFound, invalidName]) {
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    }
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

  it('rejects an Origin when the Host header is absent', () => {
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

  it('normalizes case, trailing dots, and default ports', () => {
    expect(() =>
      assertSameOrigin(
        contextWithHeaders({ origin: 'https://LANNEXUS.local.:443', host: 'lannexus.local:443' }),
        'https://lannexus.local',
      ),
    ).not.toThrow();
  });

  it('rejects a mismatched Origin host', () => {
    expect(() =>
      assertSameOrigin(
        contextWithHeaders({ origin: 'https://evil.example', host: 'repo.local:4000' }),
        expected,
      ),
    ).toThrow(ForbiddenError);
  });

  it('rejects a non-LAN host different from the configured public host', () => {
    expect(() =>
      assertSameOrigin(
        contextWithHeaders({ origin: 'https://evil.example', host: 'evil.example' }),
        expected,
      ),
    ).toThrow(ForbiddenError);
  });

  it('rejects an unparseable Origin', () => {
    expect(() =>
      assertSameOrigin(contextWithHeaders({ origin: 'null', host: 'repo.local:4000' }), expected),
    ).toThrow(ForbiddenError);
  });
});
