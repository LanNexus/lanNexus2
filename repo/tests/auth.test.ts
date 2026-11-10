import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createTestContext, type TestContext, uploadForm } from './helpers/app';
import { makeGameZip, PNG_BYTES } from './helpers/zip';

const TOKEN = 'test-secret-token';

describe('repo auth token', () => {
  let ctx: TestContext;

  afterEach(() => {
    ctx?.cleanup();
  });

  describe('when unconfigured', () => {
    beforeEach(() => {
      ctx = createTestContext();
    });

    it('allows writes without a token', async () => {
      const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });
      const res = await ctx.app.request('/games', { method: 'POST', body: uploadForm(zip) });
      expect(res.status).toBe(201);
    });

    it('treats an empty configured token as unconfigured', async () => {
      ctx.cleanup();
      ctx = createTestContext({ REPO_AUTH_TOKEN: '' });

      const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });
      const res = await ctx.app.request('/games', { method: 'POST', body: uploadForm(zip) });
      expect(res.status).toBe(201);
    });
  });

  describe('when configured', () => {
    beforeEach(() => {
      ctx = createTestContext({ REPO_AUTH_TOKEN: TOKEN });
    });

    function authed(zip: Uint8Array) {
      return ctx.app.request('/games', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
        body: uploadForm(zip),
      });
    }

    async function seed() {
      const res = await authed(makeGameZip({ id: 'game-1', name: 'Test Game' }, { 'icon.png': PNG_BYTES }));
      expect(res.status).toBe(201);
    }

    it('rejects upload without a token', async () => {
      const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });
      const res = await ctx.app.request('/games', { method: 'POST', body: uploadForm(zip) });
      expect(res.status).toBe(401);

      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({ message: 'Invalid or missing auth token', code: 'UNAUTHORIZED' });
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
    });

    it('rejects an invalid token', async () => {
      const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });
      const res = await ctx.app.request('/games', {
        method: 'POST',
        headers: { authorization: 'Bearer wrong-token' },
        body: uploadForm(zip),
      });
      expect(res.status).toBe(401);
    });

    it('rejects a non-bearer scheme without falling back to open', async () => {
      const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });
      const res = await ctx.app.request('/games', {
        method: 'POST',
        headers: { authorization: `Basic ${TOKEN}` },
        body: uploadForm(zip),
      });
      expect(res.status).toBe(401);
    });

    it('rejects malformed authorization headers without falling back to open', async () => {
      const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });
      const malformed = [
        'Bearer', // scheme with no token
        'Bearer   ', // scheme with only whitespace
        TOKEN, // token without a scheme
        `Bearer ${TOKEN} extra`, // trailing junk is not the exact token
      ];

      for (const authorization of malformed) {
        const res = await ctx.app.request('/games', {
          method: 'POST',
          headers: { authorization },
          body: uploadForm(zip),
        });
        expect(res.status).toBe(401);
      }
    });

    it('accepts a valid token with a case-insensitive scheme', async () => {
      const zip = makeGameZip({ id: 'game-1', name: 'Test Game' });
      const res = await ctx.app.request('/games', {
        method: 'POST',
        headers: { authorization: `bearer ${TOKEN}` },
        body: uploadForm(zip),
      });
      expect(res.status).toBe(201);
    });

    it('rejects rename without a token', async () => {
      await seed();
      const res = await ctx.app.request('/games/game-1', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed' }),
      });
      expect(res.status).toBe(401);
    });

    it('rejects delete without a token', async () => {
      await seed();
      const res = await ctx.app.request('/games/game-1', { method: 'DELETE' });
      expect(res.status).toBe(401);
    });

    it('allows rename and delete with a token', async () => {
      await seed();

      const patch = await ctx.app.request('/games/game-1', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ name: 'Renamed' }),
      });
      expect(patch.status).toBe(200);

      const del = await ctx.app.request('/games/game-1', {
        method: 'DELETE',
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(del.status).toBe(204);
    });

    it('keeps reads public', async () => {
      await seed();
      expect((await ctx.app.request('/games')).status).toBe(200);
      expect((await ctx.app.request('/games/game-1')).status).toBe(200);
      expect((await ctx.app.request('/games/game-1/manifest')).status).toBe(200);
      expect((await ctx.app.request('/games/game-1/download')).status).toBe(200);
    });
  });
});
