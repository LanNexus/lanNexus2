import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { imageUrl } from '@/shared/images';
import { createTestContext, TestContext, uploadForm } from './helpers/app';
import { makeGameZip } from './helpers/zip';

describe('image URL scheme validation', () => {
  describe('imageUrl', () => {
    const id = 'game-1';
    const publicUrl = 'http://test.local';

    it('rejects javascript:, data:, and vbscript: URLs', () => {
      expect(imageUrl('javascript:alert(1)', id, publicUrl)).toBeNull();
      expect(imageUrl('JavaScript:alert(1)', id, publicUrl)).toBeNull();
      expect(imageUrl('data:text/html,<script>alert(1)</script>', id, publicUrl)).toBeNull();
      expect(imageUrl('vbscript:msgbox(1)', id, publicUrl)).toBeNull();
    });

    it('rejects other non-http schemes', () => {
      expect(imageUrl('ftp://example.com/a.png', id, publicUrl)).toBeNull();
      expect(imageUrl('file:///etc/passwd', id, publicUrl)).toBeNull();
    });

    it('preserves http(s) and root-relative URLs', () => {
      expect(imageUrl('https://example.com/a.png', id, publicUrl)).toBe('https://example.com/a.png');
      expect(imageUrl('http://example.com/a.png', id, publicUrl)).toBe('http://example.com/a.png');
      expect(imageUrl('/uploads/a.png', id, publicUrl)).toBe('/uploads/a.png');
    });

    it('rewrites safe images/ paths and rejects traversal', () => {
      expect(imageUrl('images/icon.png', id, publicUrl)).toBe(
        `${publicUrl}/games/game-1/images/icon.png`,
      );
      expect(imageUrl('images/../../evil.png', id, publicUrl)).toBeNull();
      expect(imageUrl('images/..\\evil.png', id, publicUrl)).toBeNull();
    });

    it('returns null for empty and non-string values', () => {
      expect(imageUrl('', id, publicUrl)).toBeNull();
      expect(imageUrl(null, id, publicUrl)).toBeNull();
      expect(imageUrl(undefined, id, publicUrl)).toBeNull();
      expect(imageUrl(42, id, publicUrl)).toBeNull();
    });
  });

  describe('serialization through the API', () => {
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

    it('serializes dangerous image fields to null in detail and summary', async () => {
      const zip = makeGameZip({
        id: 'game-1',
        name: 'XSS Game',
        icon: 'javascript:alert(1)',
        logo: 'data:text/html,<script>alert(1)</script>',
        headerImage: 'images/../../evil.png',
        imageCard: 'vbscript:msgbox(1)',
        heroImage: 'https://example.com/hero.png',
      });
      const uploaded = await upload(zip);
      expect(uploaded.status).toBe(201);

      const detail = await ctx.app.request('/games/game-1');
      const detailBody = (await detail.json()) as Record<string, unknown>;
      expect(detailBody.icon).toBeNull();
      expect(detailBody.logo).toBeNull();
      expect(detailBody.headerImage).toBeNull();
      expect(detailBody.imageCard).toBeNull();
      expect(detailBody.heroImage).toBe('https://example.com/hero.png');

      const list = await ctx.app.request('/games');
      const listBody = (await list.json()) as { items: Array<Record<string, unknown>> };
      const summary = listBody.items.find((item) => item.id === 'game-1');
      expect(summary).toBeDefined();
      expect(summary?.icon).toBeNull();
      expect(summary?.logo).toBeNull();
      expect(summary?.headerImage).toBeNull();
      expect(summary?.imageCard).toBeNull();
      expect(summary?.heroImage).toBe('https://example.com/hero.png');
    });

    it('preserves safe absolute and root-relative image fields', async () => {
      const zip = makeGameZip({
        id: 'game-1',
        icon: 'https://example.com/a.png',
        logo: 'http://example.com/b.png',
        headerImage: '/uploads/c.png',
      });
      const uploaded = await upload(zip);
      expect(uploaded.status).toBe(201);

      const detail = await ctx.app.request('/games/game-1');
      const body = (await detail.json()) as Record<string, unknown>;
      expect(body.icon).toBe('https://example.com/a.png');
      expect(body.logo).toBe('http://example.com/b.png');
      expect(body.headerImage).toBe('/uploads/c.png');
      expect(body.imageCard).toBeNull();
      expect(body.heroImage).toBeNull();
    });
  });
});
