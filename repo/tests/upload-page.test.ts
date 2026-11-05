import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createTestContext, TestContext } from './helpers/app';

describe('GET /upload', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('serves the self-contained upload page as HTML', async () => {
    const res = await ctx.app.request('/upload');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');

    const html = await res.text();
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<form');
    expect(html).toContain('type="file"');
    expect(html).toContain('accept=".zip,application/zip"');
    expect(html).toContain("fetch('/games'");
    expect(html).toContain('/games?limit=100');
  });

  it('makes no external asset requests', async () => {
    const html = await (await ctx.app.request('/upload')).text();
    expect(html).not.toContain('<link');
    expect(html).not.toContain('src="http');
    expect(html).not.toContain('@import');
  });

  it('leaves the admin home page and the JSON API untouched', async () => {
    const home = await ctx.app.request('/');
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toContain('text/html');

    const games = await ctx.app.request('/games');
    expect(games.status).toBe(200);
    expect(games.headers.get('content-type')).toContain('application/json');
  });
});
