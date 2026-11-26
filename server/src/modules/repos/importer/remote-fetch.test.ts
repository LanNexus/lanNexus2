import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BadRequestError } from '../../../shared/errors';
import {
  isPrivateAddress,
  normalizeBaseUrl,
  readJsonWithLimit,
  rewriteRemoteImageUrls,
  safeFetch,
  streamResponseToFile,
} from './remote-fetch';

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('Expected the promise to reject, but it resolved');
}

describe('isPrivateAddress', () => {
  const cases: Array<[string, boolean]> = [
    // IPv4 loopback and unspecified
    ['127.0.0.1', true],
    ['127.255.255.255', true],
    ['0.0.0.0', true],
    // RFC1918 private ranges
    ['10.0.0.1', true],
    ['10.255.255.255', true],
    ['172.16.0.1', true],
    ['172.31.255.255', true],
    ['192.168.0.1', true],
    ['192.168.255.255', true],
    // link-local
    ['169.254.0.1', true],
    ['169.254.255.255', true],
    // CGNAT
    ['100.64.0.1', true],
    ['100.127.255.255', true],
    // IPv6 unspecified and loopback
    ['::', true],
    ['::1', true],
    // IPv6 multicast
    ['ff02::1', true],
    ['ff00::1', true],
    // IPv6 link-local fe80::/10
    ['fe80::1', true],
    ['fe90::1', true],
    ['fea0::1', true],
    ['feb0::1', true],
    ['FE80::1', true],
    // IPv6 unique local fc00::/7
    ['fc00::1', true],
    ['fdff:ffff::1', true],
    // IPv4-mapped IPv6 delegates to the IPv4 rules
    ['::ffff:127.0.0.1', true],
    ['::ffff:10.0.0.1', true],
    ['::ffff:169.254.169.254', true],
    ['::ffff:7f00:1', true],
    ['::ffff:c0a8:1', true],
    ['::ffff:8.8.8.8', false],
    // Reserved / documentation / benchmarking IPv4
    ['240.0.0.1', true],
    ['255.255.255.255', true],
    ['192.0.2.1', true],
    ['198.51.100.1', true],
    ['203.0.113.1', true],
    ['198.18.0.1', true],
    // Public IPv4
    ['8.8.8.8', false],
    ['1.1.1.1', false],
    ['9.255.255.255', false],
    ['100.63.0.1', false],
    ['100.128.0.1', false],
    ['169.253.0.1', false],
    ['172.15.0.1', false],
    ['172.32.0.1', false],
    ['192.169.0.1', false],
    // Public IPv6
    ['2001:4860:4860::8888', false],
    ['2606:4700:4700::1111', false],
    ['fb00::1', true],
    ['fec0::1', true],
    ['fe00::1', true],
    ['fed0::1', true],
    ['224.0.0.1', true],
    ['239.255.255.255', true],
    ['241.0.0.1', true],
    ['192.0.0.1', true],
    ['2001:db8::1', true],
    ['2002:7f00:1::', true],
    // Malformed / unparseable
    ['999.0.0.1', false],
    ['abc', false],
  ];

  for (const [ip, expected] of cases) {
    it(`classifies ${ip} as ${expected ? 'private' : 'public'}`, () => {
      expect(isPrivateAddress(ip)).toBe(expected);
    });
  }
});

describe('normalizeBaseUrl', () => {
  function expectBadRequest(raw: string, message: string): void {
    try {
      normalizeBaseUrl(raw);
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestError);
      expect((err as Error).message).toBe(message);
      return;
    }
    throw new Error(`Expected BadRequestError: ${message}`);
  }

  it('keeps a plain http(s) URL unchanged', () => {
    expect(normalizeBaseUrl('http://example.com')).toBe('http://example.com');
    expect(normalizeBaseUrl('https://repo.example.com/base')).toBe(
      'https://repo.example.com/base',
    );
  });

  it('strips trailing slashes', () => {
    expect(normalizeBaseUrl('http://example.com/')).toBe('http://example.com');
    expect(normalizeBaseUrl('http://example.com///')).toBe('http://example.com');
    expect(normalizeBaseUrl('https://repo.example.com/base/')).toBe(
      'https://repo.example.com/base',
    );
  });

  it('rejects malformed URLs', () => {
    expectBadRequest('not-a-url', 'Invalid repository URL');
    expectBadRequest('http://', 'Invalid repository URL');
  });

  it('rejects non-http(s) schemes', () => {
    expectBadRequest('ftp://example.com', 'Repository URL must use http or https');
    expectBadRequest('file:///etc/passwd', 'Repository URL must use http or https');
  });

  it('rejects credentials', () => {
    expectBadRequest(
      'http://user:pass@example.com',
      'Repository URL must not contain credentials',
    );
    expectBadRequest(
      'https://user@example.com',
      'Repository URL must not contain credentials',
    );
  });

  it('rejects query strings and hashes', () => {
    expectBadRequest(
      'http://example.com/?a=1',
      'Repository URL must not contain a query or hash',
    );
    expectBadRequest(
      'http://example.com#frag',
      'Repository URL must not contain a query or hash',
    );
  });
});

describe('rewriteRemoteImageUrls', () => {
  const repoId = 7;
  const apiPrefix = '/api/v1';

  it('rewrites all five image fields matching the remote pattern', () => {
    const payload = {
      id: 'game-1',
      icon: 'https://repo.example.com/games/game-1/images/icon.png',
      logo: 'http://repo.example.com:4000/games/game-1/images/logo.jpg',
      headerImage: 'https://repo.example.com/games/game-1/images/header.webp',
      imageCard: 'https://repo.example.com/games/game-1/images/card.gif',
      heroImage: 'https://repo.example.com/games/game-1/images/hero.jpeg',
      untouched: 'https://repo.example.com/games/game-1/images/other.png',
    };

    const result = rewriteRemoteImageUrls(payload, repoId, apiPrefix);

    expect(result.icon).toBe('/api/v1/repos/7/games/game-1/images/icon.png');
    expect(result.logo).toBe('/api/v1/repos/7/games/game-1/images/logo.jpg');
    expect(result.headerImage).toBe('/api/v1/repos/7/games/game-1/images/header.webp');
    expect(result.imageCard).toBe('/api/v1/repos/7/games/game-1/images/card.gif');
    expect(result.heroImage).toBe('/api/v1/repos/7/games/game-1/images/hero.jpeg');
    expect(result.untouched).toBe(
      'https://repo.example.com/games/game-1/images/other.png',
    );
  });

  it('leaves values that do not match the pattern untouched', () => {
    const payload = {
      icon: 'images/icon.png',
      logo: '/uploads/games/icon.png',
      headerImage: 'ftp://host/games/game-1/images/a.png',
      imageCard: 'https://evil.com/other/games/game-1/images/a.png',
      heroImage: 'https://host/games/game-1/images/sub/a.png',
      other: 'https://host/games/game-1/images/a.png',
      numeric: 42,
      nul: null,
    };
    const before = { ...payload };

    const result = rewriteRemoteImageUrls(payload, repoId, apiPrefix);

    expect(result).toEqual(before);
  });

  it('does not mutate the input payload', () => {
    const payload = { icon: 'https://host/games/g1/images/a.png' };
    rewriteRemoteImageUrls(payload, 1, '/api/v1');
    expect(payload.icon).toBe('https://host/games/g1/images/a.png');
  });
});

describe('safeFetch', () => {
  let server: ReturnType<typeof Bun.serve>;
  let evilServer: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let evilReceived: Array<{ authorization: string | null; body: string }>;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        switch (url.pathname) {
          case '/ok':
            return new Response('hello');
          case '/accept':
            return new Response(JSON.stringify({ accept: req.headers.get('accept') ?? null }));
          case '/post': {
            const body = await req.text();
            return new Response(
              JSON.stringify({
                method: req.method,
                authorization: req.headers.get('authorization'),
                contentType: req.headers.get('content-type'),
                body,
              }),
              { headers: { 'content-type': 'application/json' } },
            );
          }
          case '/redirect':
            return new Response(null, { status: 302, headers: { location: '/ok' } });
          case '/redirect-same-origin':
            return new Response(null, { status: 307, headers: { location: '/post' } });
          case '/redirect-302':
            return new Response(null, { status: 302, headers: { location: '/post' } });
          case '/redirect-308':
            return new Response(null, { status: 308, headers: { location: '/post' } });
          case '/redirect-303':
            return new Response(null, { status: 303, headers: { location: '/post' } });
          case '/redirect-cross-origin':
            return new Response(null, {
              status: 302,
              headers: { location: `http://localhost:${evilServer.port}/collect` },
            });
          case '/loop-a':
            return new Response(null, { status: 302, headers: { location: '/loop-b' } });
          case '/loop-b':
            return new Response(null, { status: 302, headers: { location: '/loop-a' } });
          case '/missing':
            return new Response('not found', { status: 404 });
          case '/slow':
            await new Promise((resolve) => setTimeout(resolve, 300));
            return new Response('finally');
          default:
            return new Response('unexpected', { status: 500 });
        }
      },
    });
    evilReceived = [];
    evilServer = Bun.serve({
      port: 0,
      async fetch(req) {
        evilReceived.push({
          authorization: req.headers.get('authorization'),
          body: await req.text(),
        });
        return new Response('ok');
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
    evilServer.stop(true);
  });

  it('returns a successful response', async () => {
    const response = await safeFetch(`${baseUrl}/ok`, { timeoutMs: 2000 });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('hello');
  });

  it('follows manual redirects', async () => {
    const response = await safeFetch(`${baseUrl}/redirect`, { timeoutMs: 2000 });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('hello');
  });

  it('rejects redirect loops', async () => {
    const err = await catchError(safeFetch(`${baseUrl}/loop-a`, { timeoutMs: 2000 }));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Repository redirected too many times');
  });

  it('passes 4xx responses through without throwing', async () => {
    const response = await safeFetch(`${baseUrl}/missing`, { timeoutMs: 2000 });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('not found');
  });

  it('times out slow responses', async () => {
    const err = await catchError(safeFetch(`${baseUrl}/slow`, { timeoutMs: 50 }));
    // The exact error type is engine-specific (AbortSignal timeout), so just
    // assert that the request did not hang past the deadline.
    expect(err).toBeDefined();
  });

  it('blocks private addresses when denyPrivate is set', async () => {
    const err = await catchError(
      safeFetch(`${baseUrl}/ok`, { timeoutMs: 2000, denyPrivate: true }),
    );
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe(
      'Repository host resolves to a private or reserved address',
    );
  });

  it('allows private addresses by default', async () => {
    const response = await safeFetch(`${baseUrl}/ok`, { timeoutMs: 2000 });
    expect(response.status).toBe(200);
  });

  it('sends the accept header when provided', async () => {
    const response = await safeFetch(`${baseUrl}/accept`, {
      timeoutMs: 2000,
      accept: 'application/json',
    });
    const body = (await response.json()) as { accept: string | null };
    expect(body.accept).toBe('application/json');
  });

  it('sends method, body, and custom headers', async () => {
    const form = new FormData();
    form.append('file', new Blob(['hello-game']), 'game.zip');

    const response = await safeFetch(`${baseUrl}/post`, {
      method: 'POST',
      body: form,
      headers: { authorization: 'Bearer token-123' },
      timeoutMs: 2000,
    });
    const body = (await response.json()) as {
      method: string;
      authorization: string | null;
      contentType: string | null;
      body: string;
    };
    expect(body.method).toBe('POST');
    expect(body.authorization).toBe('Bearer token-123');
    expect(body.contentType).toContain('multipart/form-data');
    expect(body.body).toContain('hello-game');
  });

  it('keeps method, body, and credentials on a same-origin 307 redirect', async () => {
    const form = new FormData();
    form.append('file', new Blob(['hello-game']), 'game.zip');

    const response = await safeFetch(`${baseUrl}/redirect-same-origin`, {
      method: 'POST',
      body: form,
      headers: { authorization: 'Bearer token-123' },
      timeoutMs: 2000,
    });
    const body = (await response.json()) as {
      method: string;
      authorization: string | null;
      body: string;
    };
    expect(body.method).toBe('POST');
    expect(body.authorization).toBe('Bearer token-123');
    expect(body.body).toContain('hello-game');
  });

  it('preserves method, body, and headers on a same-origin 308 redirect', async () => {
    const form = new FormData();
    form.append('file', new Blob(['hello-game']), 'game.zip');

    const response = await safeFetch(`${baseUrl}/redirect-308`, {
      method: 'POST',
      body: form,
      headers: { authorization: 'Bearer token-123' },
      timeoutMs: 2000,
    });
    const body = (await response.json()) as {
      method: string;
      authorization: string | null;
      body: string;
    };
    expect(body.method).toBe('POST');
    expect(body.authorization).toBe('Bearer token-123');
    expect(body.body).toContain('hello-game');
  });

  it('drops the body and converts POST to GET on a same-origin 302 redirect', async () => {
    const form = new FormData();
    form.append('file', new Blob(['hello-game']), 'game.zip');

    const response = await safeFetch(`${baseUrl}/redirect-302`, {
      method: 'POST',
      body: form,
      timeoutMs: 2000,
    });
    const body = (await response.json()) as { method: string; body: string };
    expect(body.method).toBe('GET');
    expect(body.body).toBe('');
  });

  it('drops the body and converts to GET on a 303 redirect', async () => {
    const form = new FormData();
    form.append('file', new Blob(['hello-game']), 'game.zip');

    const response = await safeFetch(`${baseUrl}/redirect-303`, {
      method: 'POST',
      body: form,
      timeoutMs: 2000,
    });
    const body = (await response.json()) as { method: string; body: string };
    expect(body.method).toBe('GET');
    expect(body.body).toBe('');
  });

  it('never follows a cross-origin redirect or forwards the token', async () => {
    const form = new FormData();
    form.append('file', new Blob(['hello-game']), 'game.zip');

    const err = await catchError(
      safeFetch(`${baseUrl}/redirect-cross-origin`, {
        method: 'POST',
        body: form,
        headers: { authorization: 'Bearer token-123' },
        timeoutMs: 2000,
      }),
    );
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Repository redirected to a different origin');
    expect(evilReceived).toHaveLength(0);
  });
});

describe('readJsonWithLimit', () => {
  it('parses JSON objects', async () => {
    const response = new Response(JSON.stringify({ a: 1, nested: { b: [1, 2] } }));
    expect(await readJsonWithLimit(response, 1000)).toEqual({ a: 1, nested: { b: [1, 2] } });
  });

  it('rejects invalid JSON', async () => {
    const response = new Response('{not json');
    const err = await catchError(readJsonWithLimit(response, 1000));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Repository returned invalid JSON');
  });

  it('rejects bodies larger than the limit', async () => {
    const response = new Response('x'.repeat(11));
    const err = await catchError(readJsonWithLimit(response, 10));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Repository response is too large');
  });

  it('enforces the cap while streaming a body without content-length', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(16));
        controller.enqueue(new Uint8Array(16));
        controller.close();
      },
    });
    const response = new Response(stream);
    const err = await catchError(readJsonWithLimit(response, 10));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Repository response is too large');
  });

  it('allows bodies exactly at the limit', async () => {
    const response = new Response('{"a":1}');
    expect(await readJsonWithLimit(response, 7)).toEqual({ a: 1 });
  });

  it('measures UTF-8 byte length rather than character count', async () => {
    // Three characters, six UTF-8 bytes.
    const response = new Response('ééé');
    const err = await catchError(readJsonWithLimit(response, 5));
    expect((err as Error).message).toBe('Repository response is too large');
  });
});

describe('streamResponseToFile', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-fetch-stream-'));

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('streams a text body to disk', async () => {
    const destination = path.join(tmpDir, 'text.txt');
    await streamResponseToFile(new Response('hello world'), destination, 1024);
    expect(fs.readFileSync(destination, 'utf8')).toBe('hello world');
  });

  it('streams binary bodies unchanged', async () => {
    const bytes = new Uint8Array([0, 1, 2, 254, 255]);
    const destination = path.join(tmpDir, 'binary.bin');
    await streamResponseToFile(new Response(bytes), destination, 1024);
    expect(fs.readFileSync(destination).equals(Buffer.from(bytes))).toBe(true);
  });

  it('rejects an empty response body', async () => {
    const destination = path.join(tmpDir, 'empty.bin');
    const err = await catchError(streamResponseToFile(new Response(null), destination, 1024));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe('Repository returned an empty response');
  });

  it('refuses a declared content-length above the cap', async () => {
    const response = new Response('hi');
    response.headers.set('content-length', '1000');
    const destination = path.join(tmpDir, 'declared.bin');
    const err = await catchError(streamResponseToFile(response, destination, 10));
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe(
      'Repository response exceeds the maximum allowed size',
    );
  });

  it('aborts when the streamed body exceeds the cap', async () => {
    const destination = path.join(tmpDir, 'oversize.bin');
    const err = await catchError(
      streamResponseToFile(new Response('x'.repeat(100)), destination, 10),
    );
    expect(err).toBeInstanceOf(BadRequestError);
    expect((err as Error).message).toBe(
      'Repository response exceeds the maximum allowed size',
    );
  });
});
