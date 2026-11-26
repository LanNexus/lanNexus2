import { afterAll, describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { Request, Response, RequestHandler } from 'express';
import express from 'express';
import multer from 'multer';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { readdir } from 'node:fs/promises';
import { ingestUpload, commitIngestion, getIngestionLease, getIngestionSignal } from './ingestion';
import { acquireTransfer } from '@/shared/utils/transfer-admission';
import { BadRequestError, ServiceUnavailableError } from '@/shared/errors';

const directory = await mkdtemp(path.join(os.tmpdir(), 'ingestion-test-'));
afterAll(() => rm(directory, { recursive: true, force: true }));
function deferred<T = void>() { return Promise.withResolvers<T>(); }
function context() {
  const req = Object.assign(new EventEmitter(), { headers: {}, complete: true, destroyed: false, aborted: false,
    destroy() { this.destroyed = true; this.aborted = true; (this as unknown as EventEmitter).emit('aborted'); return this; },
  }) as unknown as Request;
  const sent = deferred<unknown>();
  const res = Object.assign(new EventEmitter(), { destroyed: false, headersSent: false, statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.headersSent = true; sent.resolve(value); return this; },
  }) as unknown as Response;
  return { req, res, sent };
}
function assertOneHeld() {
  const release = acquireTransfer();
  try { expect(() => acquireTransfer()).toThrow(ServiceUnavailableError); }
  finally { release(); }
}
function assertCapacityRestored() {
  const first = acquireTransfer();
  const second = acquireTransfer();
  first(); second();
}

describe('upload ingestion admission', () => {
  it('rejects before parsing when both shared slots are occupied', async () => {
    const first = acquireTransfer(); const second = acquireTransfer();
    let parsed = false;
    const { req, res } = context();
    const failure = deferred<unknown>();
    try {
      ingestUpload({ directory, maxBytes: 16 }, (_req, _res, next) => { parsed = true; next(); }, async () => null)(req, res, failure.resolve);
      expect(await failure.promise).toBeInstanceOf(ServiceUnavailableError);
      expect(parsed).toBe(false);
    } finally { first(); second(); }
    assertCapacityRestored();
  });

  it('checks the upload volume conservatively even with a tiny Content-Length', async () => {
    const { req, res } = context(); req.headers['content-length'] = '1';
    let parsed = false;
    const failure = deferred<unknown>();
    ingestUpload({ directory, maxBytes: Number.MAX_SAFE_INTEGER }, (_req, _res, next) => { parsed = true; next(); }, async () => null)(req, res, failure.resolve);
    expect(await failure.promise).toBeInstanceOf(ServiceUnavailableError);
    expect(parsed).toBe(false);
    assertCapacityRestored();
  });

  it('explicitly uncapped uploads skip maximum-based preflights but retain admission', async () => {
    const { req, res, sent } = context();
    req.headers['content-length'] = String(Number.MAX_SAFE_INTEGER);
    const failure = deferred<unknown>();
    // A nonexistent directory demonstrates that no maximum-based statfs is attempted.
    ingestUpload({ directory: path.join(directory, 'not-created'), maxBytes: null }, (_req, _res, next) => {
      assertOneHeld();
      next();
    }, async request => {
      expect(getIngestionSignal(request)).toBeDefined();
      assertOneHeld();
      return { accepted: true };
    })(req, res, failure.resolve);
    expect(await Promise.race([sent.promise, failure.promise])).toEqual({ accepted: true });
    await Promise.resolve();
    assertCapacityRestored();
  });

  it('uncapped uploads still remove uncommitted files and release admission on validation failure', async () => {
    const { req, res } = context();
    const failure = deferred<unknown>();
    req.headers['content-length'] = String(Number.MAX_SAFE_INTEGER);
    const file = path.join(directory, 'uncapped-invalid.zip');
    await Bun.write(file, 'tiny invalid container');
    const expected = new BadRequestError('Invalid ZIP');
    ingestUpload({ directory, maxBytes: null }, (request, _res, next) => {
      request.file = { path: file } as Express.Multer.File;
      next();
    }, async request => {
      expect(getIngestionSignal(request)?.aborted).toBe(false);
      assertOneHeld();
      throw expected;
    })(req, res, failure.resolve);
    expect(await failure.promise).toBe(expected);
    expect(await Bun.file(file).exists()).toBe(false);
    expect(getIngestionLease(req)).toBeUndefined();
    assertCapacityRestored();
  });

  it('holds one slot through parsing and terminal work, reusing the request lease', async () => {
    const { req, res, sent } = context();
    const parsing = deferred(); const parsed = deferred(); const working = deferred(); const done = deferred();
    const failure = deferred<unknown>();
    const parse: RequestHandler = (_req, _res, next) => { parsing.resolve(); void parsed.promise.then(() => next()); };
    ingestUpload({ directory, maxBytes: 16 }, parse, async request => {
      expect(getIngestionLease(request)).toBeDefined();
      working.resolve(); await done.promise; return { ok: true };
    })(req, res, failure.resolve);
    await parsing.promise; assertOneHeld();
    parsed.resolve(); await working.promise; assertOneHeld();
    done.resolve(); expect(await sent.promise).toEqual({ ok: true });
    await Promise.resolve();
    expect(res.statusCode).toBe(201);
    expect(getIngestionLease(req)).toBeUndefined();
    assertCapacityRestored();
  });

  it('handles parser next(error), removes the partial upload, then releases', async () => {
    const { req, res } = context(); const failure = deferred<unknown>();
    const file = path.join(directory, 'parser-partial.zip'); await Bun.write(file, 'partial');
    const expected = new BadRequestError('Parser rejected upload');
    ingestUpload({ directory, maxBytes: 16 }, (request, _res, next) => {
      request.file = { path: file } as Express.Multer.File; next(expected);
    }, async () => { throw new Error('Must not run'); })(req, res, failure.resolve);
    expect(await failure.promise).toBe(expected);
    expect(await Bun.file(file).exists()).toBe(false);
    assertCapacityRestored();
  });

  it('does not release an aborted parser until storage cleanup has settled', async () => {
    const { req, res } = context(); const failure = deferred<unknown>();
    const parsing = deferred(); const closed = deferred();
    const file = path.join(directory, 'aborted-parser.zip'); await Bun.write(file, 'partial');
    ingestUpload({ directory, maxBytes: 16 }, (request, _res, next) => {
      request.file = { path: file } as Express.Multer.File;
      parsing.resolve(); void closed.promise.then(() => next(new Error('Storage closed after abort')));
    }, async () => null)(req, res, failure.resolve);
    await parsing.promise; res.emit('close');
    assertOneHeld();
    closed.resolve(); expect(await failure.promise).toBeInstanceOf(Error);
    expect(await Bun.file(file).exists()).toBe(false);
    assertCapacityRestored();
  });

  it('keeps admission until aborted work settles and cleanup completes', async () => {
    const { req, res } = context(); const failure = deferred<unknown>();
    const working = deferred(); const done = deferred();
    const file = path.join(directory, 'aborted-work.zip'); await Bun.write(file, 'partial');
    ingestUpload({ directory, maxBytes: 16 }, (request, _res, next) => {
      request.file = { path: file } as Express.Multer.File; next();
    }, async request => {
      working.resolve(); await done.promise; getIngestionSignal(request)?.throwIfAborted(); return null;
    })(req, res, failure.resolve);
    await working.promise; res.emit('close'); assertOneHeld();
    done.resolve(); expect(await failure.promise).toBeInstanceOf(Error);
    expect(await Bun.file(file).exists()).toBe(false);
    assertCapacityRestored();
  });

  it('preserves files already committed to database metadata on a later failure', async () => {
    const { req, res } = context(); const failure = deferred<unknown>();
    const file = path.join(directory, 'committed.zip'); await Bun.write(file, 'saved');
    ingestUpload({ directory, maxBytes: 16 }, (request, _res, next) => {
      request.file = { path: file } as Express.Multer.File; next();
    }, async request => { commitIngestion(request); throw new Error('Failure after commit'); })(req, res, failure.resolve);
    expect(await failure.promise).toBeInstanceOf(Error);
    expect(await Bun.file(file).exists()).toBe(true);
    assertCapacityRestored();
  });

  it('keeps real Multer disk cleanup inside admission when a socket aborts mid-file', async () => {
    const uploadDirectory = await mkdtemp(path.join(directory, 'network-'));
    const started = deferred(); const failed = deferred<unknown>();
    const parser = multer({ storage: multer.diskStorage({ destination: uploadDirectory, filename(_req, _file, callback) {
      callback(null, 'partial.zip'); started.resolve();
    } }), limits: { fileSize: 1024 * 1024 } }).single('archive');
    const app = express();
    app.post('/', ingestUpload({ directory: uploadDirectory, maxBytes: 1024 * 1024 }, parser, async () => { throw new Error('Incomplete upload must not reach work'); }));
    app.use((error: unknown, _req: Request, _res: Response, _next: unknown) => { failed.resolve(error); });
    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing test address');
    const socket = connect(address.port, '127.0.0.1');
    socket.on('error', () => {});
    try {
      await new Promise<void>(resolve => socket.once('connect', resolve));
      socket.write('POST / HTTP/1.1\r\nHost: localhost\r\nContent-Type: multipart/form-data; boundary=test\r\nContent-Length: 1000000\r\n\r\n--test\r\nContent-Disposition: form-data; name="archive"; filename="test.zip"\r\nContent-Type: application/zip\r\n\r\n');
      socket.write(Buffer.alloc(16 * 1024, 1));
      await started.promise;
      assertOneHeld();
      socket.destroy();
      expect(await failed.promise).toBeInstanceOf(Error);
      expect(await readdir(uploadDirectory)).toEqual([]);
      assertCapacityRestored();
    } finally {
      socket.destroy(); server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING' ? reject(error) : resolve()));
    }
  });
});
