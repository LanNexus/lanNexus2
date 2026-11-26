import yauzl, { type Entry, type ZipFile } from 'yauzl';
import { open, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Transform, Writable, type Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { BadRequestError, ServiceUnavailableError } from '@/shared/errors';

export interface ZipLimits { maxEntryBytes: number; maxTotalBytes: number; maxEntries: number; signal?: AbortSignal }
export interface ZipSource {
  entry: Entry;
  readSmall(maxBytes: number): Promise<Buffer>;
  extract(destination: string, maxBytes?: number, onCreated?: () => void): Promise<{ size: number; checksum: string }>;
}

/** Visits and consumes every record, including ignored content, under actual-byte budgets. */
export async function readZip(filePath: string, limits: ZipLimits, visit: (source: ZipSource) => Promise<void>): Promise<{ totalBytes: number }> {
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false, strictFileNames: true }, (error, file) => {
      if (error || !file) reject(new BadRequestError('Invalid ZIP file'));
      else resolve(file);
    });
  });
  let total = 0;
  let count = 0;
  const names = new Set<string>();
  let zipError: Error | undefined;
  let active: Readable | undefined;
  const onError = (error: Error) => { zipError = error; active?.destroy(error); };
  zip.on('error', onError);
  const abort = () => { active?.destroy(new Error('ZIP import cancelled')); zip.close(); };
  limits.signal?.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      limits.signal?.throwIfAborted();
      if (zipError) throw zipError;
      const entry = await new Promise<Entry | null>((resolve, reject) => {
        const done = (value: Entry | null) => { cleanup(); resolve(value); };
        const error = (err: Error) => { cleanup(); reject(err); };
        const end = () => done(null);
        const cancelled = () => error(new Error('ZIP import cancelled'));
        const cleanup = () => { zip.off('entry', done); zip.off('end', end); zip.off('error', error); limits.signal?.removeEventListener('abort', cancelled); };
        zip.once('entry', done); zip.once('end', end); zip.once('error', error);
        limits.signal?.addEventListener('abort', cancelled, { once: true });
        zip.readEntry();
      });
      if (!entry) break;
      if (++count > limits.maxEntries) throw new BadRequestError('Import zip contains too many entries');
      const name = entry.fileName;
      const segments = name.replace(/\/$/, '').split('/');
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
      const directory = name.endsWith('/');
      const directoryAttribute = (entry.externalFileAttributes & 0x10) !== 0;
      if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[a-z]:/i.test(name) || segments.some(s => !s || s === '.' || s === '..') || (mode !== 0 && mode !== 0x8000 && mode !== 0x4000) || (!directory && (mode === 0x4000 || directoryAttribute)) || (directory && mode === 0x8000) || names.has(name) || (entry.generalPurposeBitFlag & 0x41)) {
        throw new BadRequestError('Import zip contains an unsafe or duplicate entry');
      }
      names.add(name);
      if (entry.uncompressedSize > limits.maxEntryBytes || entry.uncompressedSize + total > limits.maxTotalBytes) throw new BadRequestError('Import zip contents exceed the maximum allowed size');
      let consumed = false;
      const consume = async (output: Writable, maxBytes: number) => {
        if (consumed) throw new Error('ZIP entry already consumed');
        consumed = true;
        // A destination can fail to open before yauzl supplies its read stream.
        let outputError: Error | undefined;
        const earlyError = (error: Error) => { outputError = error; };
        output.on('error', earlyError);
        let input: Readable;
        try { input = await new Promise<Readable>((resolve, reject) => zip.openReadStream(entry, (error, stream) => error || !stream ? reject(error ?? new Error('Missing ZIP stream')) : resolve(stream))); }
        catch (error) { output.destroy(); throw error; }
        if (outputError) { input.destroy(); output.destroy(); throw outputError; }
        active = input;
        let size = 0;
        const hash = createHash('sha256');
        const counter = new Transform({ transform(chunk: Buffer, _enc, callback) {
          size += chunk.length; total += chunk.length;
          if (size > maxBytes || size > limits.maxEntryBytes || total > limits.maxTotalBytes) { callback(new BadRequestError('Import zip contents exceed the maximum allowed size')); return; }
          hash.update(chunk); callback(null, chunk);
        } });
        try { await pipeline(input, counter, output, { signal: limits.signal }); }
        finally { active = undefined; output.off('error', earlyError); }
        return { size, checksum: hash.digest('hex') };
      };
      await visit({ entry,
        async readSmall(maxBytes) {
          if (entry.uncompressedSize > maxBytes) throw new BadRequestError('Import manifest is too large');
          const chunks: Buffer[] = [];
          await consume(new Writable({ write(chunk: Buffer, _enc, cb) { chunks.push(chunk); cb(); } }), maxBytes);
          return Buffer.concat(chunks);
        },
        async extract(destination, maxBytes = limits.maxEntryBytes, onCreated) {
          if (entry.uncompressedSize > maxBytes) throw new BadRequestError('Import zip entry exceeds the maximum allowed size');
          const disk = await statfs(path.dirname(destination));
          if (entry.uncompressedSize > disk.bavail * disk.bsize) throw new ServiceUnavailableError('Insufficient free disk space to extract the ZIP entry');
          const file = await open(destination, 'wx', 0o600);
          try {
            onCreated?.();
            const output = file.createWriteStream();
            try { return await consume(output, maxBytes); }
            finally { output.destroy(); await finished(output).catch(() => {}); }
          } finally { await file.close(); }
        },
      });
      if (!consumed) await consume(new Writable({ write(_chunk, _enc, cb) { cb(); } }), limits.maxEntryBytes);
    }
    return { totalBytes: total };
  } finally {
    limits.signal?.removeEventListener('abort', abort);
    active?.destroy(); zip.close();
  }
}
