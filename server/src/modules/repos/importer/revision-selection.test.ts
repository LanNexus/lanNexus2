import { describe, expect, it } from 'bun:test';
import { selectRepoRevision, selectVerifiedRepoRevision } from './revision-selection';

const revision = {
  generation: 'c0c6d9ab-737b-420e-b7f2-4aeb9ce77b34',
  revision: 3,
  sha256: 'a'.repeat(64),
  size: 123,
  createdAt: '2026-12-06T00:00:00.000Z',
};

describe('selectRepoRevision', () => {
  it('verifies historical selections against current generation and canonical metadata', async () => {
    const historical = { ...revision, revision: 1, sha256: 'b'.repeat(64), size: 77 };
    let latest = revision;
    const requests: string[] = [];
    const server = Bun.serve({ port: 0, fetch(request) {
      const url = new URL(request.url);
      requests.push(url.search);
      return Response.json({ items: [url.searchParams.has('before') ? historical : latest], nextBefore: null });
    } });
    try {
      const options = { timeoutMs: 2000, denyPrivate: false, signal: AbortSignal.timeout(2000) };
      const url = `http://127.0.0.1:${server.port}/item`;
      expect(await selectVerifiedRepoRevision(url, options, historical)).toEqual(historical);
      expect(requests).toEqual(['', '?before=2']);
      latest = { ...revision, revision: 4 };
      expect(await selectVerifiedRepoRevision(url, options, historical)).toEqual(historical);
      await expect(selectVerifiedRepoRevision(url, options, { ...historical, size: 78 })).rejects.toThrow('does not match');
      await expect(selectVerifiedRepoRevision(url, options, { ...historical, sha256: 'c'.repeat(64) })).rejects.toThrow('does not match');
      latest = { ...revision, generation: '0d1b14b9-e06a-430e-8e80-c2a48f088eaa' };
      await expect(selectVerifiedRepoRevision(url, options, historical)).rejects.toThrow('generation');
    } finally {
      server.stop(true);
    }
  });
  it('propagates unexpected internal errors', async () => {
    const originalFetch = globalThis.fetch;
    const unexpected = new Error('unexpected internal failure');
    globalThis.fetch = (() => Promise.reject(unexpected)) as unknown as typeof fetch;
    try {
      await expect(selectRepoRevision('http://127.0.0.1/item', { timeoutMs: 2000, denyPrivate: false, signal: AbortSignal.timeout(2000) })).rejects.toBe(unexpected);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('selects the latest revision and only falls back on a list 404', async () => {
    const server = Bun.serve({ port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/old/versions') return new Response(null, { status: 404 });
      if (path === '/failed/versions') return new Response(null, { status: 503 });
      if (path === '/empty/versions') return Response.json({ items: [], nextBefore: null });
      if (path === '/invalid/versions') return Response.json({ items: [{ ...revision, sha256: 'invalid' }], nextBefore: null });
      if (path === '/unordered/versions') return Response.json({ items: [revision, { ...revision, revision: 4 }], nextBefore: null });
      return Response.json({ items: [revision, { ...revision, revision: 2 }], nextBefore: null });
    } });
    try {
      const options = { timeoutMs: 2000, denyPrivate: false, signal: AbortSignal.timeout(2000) };
      const base = `http://127.0.0.1:${server.port}`;
      expect(await selectRepoRevision(`${base}/item`, options)).toEqual(revision);
      expect(await selectRepoRevision(`${base}/old`, options)).toBeNull();
      await expect(selectRepoRevision(`${base}/failed`, options)).rejects.toThrow('503');
      await expect(selectRepoRevision(`${base}/empty`, options)).rejects.toThrow('invalid revision list');
      await expect(selectRepoRevision(`${base}/invalid`, options)).rejects.toThrow('invalid revision list');
      await expect(selectRepoRevision(`${base}/unordered`, options)).rejects.toThrow('invalid revision list');
    } finally {
      server.stop(true);
    }
  });
});