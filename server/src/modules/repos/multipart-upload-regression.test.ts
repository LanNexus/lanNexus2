import { describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, truncate } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { env } from '@/config';
import { acquireTransfer } from '@/shared/utils/transfer-admission';
import { readZip } from '@/shared/utils/zip-reader';
import { uploadZip, type RepoUploadPreparation, type RepoUploadProgress } from './multipart-upload';

// Identify only this test's staged export, without assuming no other transfer
// can create a staging directory concurrently. All fixtures are below 1 MiB.
async function locateStaging(marker: string): Promise<string> {
  for (const entry of await readdir(os.tmpdir())) {
    if (!entry.startsWith('lannexus-export-')) continue;
    const directory = path.join(os.tmpdir(), entry);
    try {
      const bytes = Buffer.from(await Bun.file(path.join(directory, 'export.zip')).arrayBuffer());
      if (bytes.includes(Buffer.from(marker))) return directory;
    } catch { /* Another transfer may have finished while scanning. */ }
  }
  throw new Error('The in-flight export was not staged on disk');
}

describe('streamed multipart ZIP upload', () => {
  it.skipIf(env.REPO_SSRF_DENY_PRIVATE)('replays the complete multipart body after an early same-origin 307 and cleans staging', async () => {
    const marker = randomUUID();
    const directory = await mkdtemp('/tmp/opencode/multipart-regression-');
    const source = path.join(directory, 'source.cfg');
    const payload = Buffer.alloc(512 * 1024, 0xa5);
    await Bun.write(source, payload);
    let staging: string | undefined;
    const calls: Array<{ method: string; auth: string | null }> = [];
    let uploadStarts = 0;
    let receivedLength = 0;
    let archiveLength = 0;
    const reports: RepoUploadProgress[] = [];
    const stagingReports: RepoUploadPreparation[] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0, maxRequestBodySize: 2 * 1024 * 1024,
      async fetch(request) {
        calls.push({ method: request.method, auth: request.headers.get('authorization') });
        if (new URL(request.url).pathname === '/start') {
          // Deliberately do not drain the first stream before redirecting.
          return new Response(null, { status: 307, headers: { location: '/receive' } });
        }
        staging = await locateStaging(marker);
        const bytes = await request.arrayBuffer();
        receivedLength = bytes.byteLength;
        expect(bytes.byteLength).toBe(Number(request.headers.get('content-length')));
        const form = await new Request(request.url, {
          method: 'POST', headers: { 'content-type': request.headers.get('content-type')! }, body: bytes,
        }).formData();
        const uploaded = form.get('file');
        expect(uploaded).toBeInstanceOf(File);
        if (!(uploaded instanceof File)) throw new Error('Missing multipart ZIP file');
        archiveLength = uploaded.size;
        expect(uploaded.name).toBe('unsafe_name_.zip');
        const zip = path.join(directory, 'received.zip');
        await Bun.write(zip, uploaded);
        const names: string[] = [];
        await readZip(zip, { maxEntryBytes: payload.length, maxTotalBytes: payload.length + 1000, maxEntries: 2 }, async source => {
          names.push(source.entry.fileName);
          if (source.entry.fileName === 'game-server.json') {
            expect((await source.readSmall(1000)).toString()).toContain(marker);
          } else {
            expect(await source.readSmall(payload.length)).toEqual(payload);
          }
        });
        expect(names).toEqual(['game-server.json', 'configs/source.cfg']);
        return Response.json({ received: true });
      },
    });
    try {
      const response = await uploadZip(`http://127.0.0.1:${server.port}/start`, {
        filename: 'unsafe"name\n.zip', entries: [
          { name: 'game-server.json', data: Buffer.from(JSON.stringify({ id: marker })) },
          { name: 'configs/source.cfg', path: source },
        ],
      }, { authorization: 'Bearer test-token' }, undefined, false, {
        onPhase: () => { uploadStarts++; },
        onPreparation: report => stagingReports.push(report),
        onProgress: report => reports.push(report),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ received: true });
      expect(calls).toEqual([
        { method: 'POST', auth: 'Bearer test-token' },
        { method: 'POST', auth: 'Bearer test-token' },
      ]);
      expect(uploadStarts).toBe(2);
      expect(reports.filter(report => report.sentBytes === 0)).toHaveLength(2);
      expect(reports.at(-1)).toEqual({ sentBytes: receivedLength, totalBytes: receivedLength, estimatedSeconds: 0 });
      expect(stagingReports[0]).toEqual({ writtenBytes: 0, totalBytes: archiveLength, estimatedSeconds: null });
      expect(stagingReports.at(-1)).toEqual({ writtenBytes: archiveLength, totalBytes: archiveLength, estimatedSeconds: 0 });
      expect(staging).toBeDefined();
      expect(await Bun.file(path.join(staging!, 'export.zip')).exists()).toBe(false);
    } finally {
      server.stop(true);
      await rm(directory, { recursive: true, force: true });
    }
  }, 15_000);

  it.skipIf(env.REPO_SSRF_DENY_PRIVATE)('reports a partial byte count and ETA during a slow upload', async () => {
    const directory = await mkdtemp('/tmp/opencode/multipart-progress-');
    const source = path.join(directory, 'source.zip');
    await Bun.write(source, '');
    await truncate(source, 24 * 1024 * 1024);
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0, maxRequestBodySize: 32 * 1024 * 1024,
      async fetch(request) {
        const reader = request.body!.getReader();
        await reader.read();
        // Allow backpressure to reach the uploader before draining the body.
        await Bun.sleep(1100);
        while (!(await reader.read()).done) { /* Drain the request. */ }
        return new Response(null, { status: 204 });
      },
    });
    try {
      const reports: RepoUploadProgress[] = [];
      const response = await uploadZip(server.url.href, {
        filename: 'export.zip', entries: [{ name: 'archive/source.zip', path: source }],
      }, {}, AbortSignal.timeout(8000), false, {
        onProgress: report => reports.push(report),
      });
      expect(response.status).toBe(204);
      expect(reports.some(report => report.sentBytes > 0 && report.sentBytes < report.totalBytes &&
        report.estimatedSeconds !== null && report.estimatedSeconds > 0)).toBe(true);
    } finally {
      server.stop(true);
      await rm(directory, { recursive: true, force: true });
    }
  }, 10_000);

  it('releases admission after an already-cancelled upload fails', async () => {
    const controller = new AbortController();
    controller.abort(new Error('client disconnected'));
    let uploadStarts = 0;
    await expect(uploadZip('http://127.0.0.1:1/not-contacted', {
      filename: 'cancelled.zip', entries: [{ name: 'manifest.json', data: Buffer.from('{}') }],
    }, {}, controller.signal, false, { onPhase: () => { uploadStarts++; } })).rejects.toThrow();
    expect(uploadStarts).toBe(0);
    // A leaked transfer reservation would make the second acquisition fail.
    const releases: Array<() => void> = [];
    try {
      releases.push(acquireTransfer());
      releases.push(acquireTransfer());
    } finally {
      for (const release of releases) release();
    }
  });
});
