import yazl from 'yazl';
import { Transform, type Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createReadStream, lstatSync, type ReadStream } from 'node:fs';
import type { Response } from 'express';
import { BadRequestError } from '@/shared/errors';
import { env } from '@/config';
import { acquireTransfer } from './transfer-admission';

export interface ZipPlan {
  filename: string;
  entries: Array<{ name: string; path: string; expectedSize?: number } | { name: string; data: Buffer }>;
}

export function zipPlanBytes(plan: ZipPlan): number {
  if (plan.entries.length > 1000 || new Set(plan.entries.map(entry => entry.name)).size !== plan.entries.length) throw new BadRequestError('Export contains too many or duplicate entries');
  let total = 0;
  for (const entry of plan.entries) {
    if ('data' in entry) {
      if (entry.data.length > 1_000_000) throw new BadRequestError('Export manifest is too large');
      total += entry.data.length;
    } else {
      const stat = lstatSync(entry.path);
      if (!stat.isFile()) throw new BadRequestError('Export source is not a regular file');
      if (entry.expectedSize !== undefined && stat.size !== entry.expectedSize) throw new BadRequestError('Export source has changed size');
      if (entry.name.startsWith('archive/') && stat.size > env.ARCHIVE_UPLOAD_MAX_BYTES) throw new BadRequestError('Archive exceeds the raw archive size limit');
      total += stat.size;
    }
  }
  if (total > env.REPO_UPLOAD_MAX_BYTES) throw new BadRequestError('Export exceeds the transfer size limit');
  return total;
}

/** ZIP64 is forced even for small exports so the format never changes at 4 GiB. */
export async function writeZip(
  plan: ZipPlan,
  output: Writable,
  maxBytes = Infinity,
  signal?: AbortSignal,
  onProgress?: (writtenBytes: number, totalBytes: number) => void,
): Promise<void> {
  const zip = new yazl.ZipFile();
  const outputStream = zip.outputStream as Readable;
  const inputs = new Set<ReadStream>();
  let stopped = false;
  let bytes = 0;
  let totalBytes: number | undefined;
  const cap = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    bytes += chunk.length;
    if (totalBytes !== undefined && bytes < totalBytes && bytes <= maxBytes) onProgress?.(bytes, totalBytes);
    callback(bytes > maxBytes ? new BadRequestError('Export exceeds the transfer size limit') : null, chunk);
  } });
  zip.on('error', (error) => outputStream.destroy(error));
  const writing = pipeline(outputStream, cap, output, { signal });
  try {
    zipPlanBytes(plan);
    for (const entry of plan.entries) {
      if ('data' in entry) {
        if (entry.data.length > 1_000_000) throw new BadRequestError('Export manifest is too large');
        zip.addBuffer(entry.data, entry.name, { compress: false });
      } else {
        const stat = lstatSync(entry.path);
        if (!stat.isFile()) throw new BadRequestError('Export source is not a regular file');
        if (entry.expectedSize !== undefined && stat.size !== entry.expectedSize) throw new BadRequestError('Export source has changed size');
        zip.addReadStreamLazy(entry.name, { compress: false, size: stat.size, mtime: stat.mtime }, (callback) => {
          if (stopped) { callback(new Error('Export cancelled'), undefined as never); return; }
          const input = createReadStream(entry.path);
          let read = 0;
          input.on('data', (chunk) => {
            read += Buffer.byteLength(chunk);
            if (entry.expectedSize !== undefined && read > entry.expectedSize) input.destroy(new BadRequestError('Export source has changed size'));
            if (entry.name.startsWith('archive/') && read > env.ARCHIVE_UPLOAD_MAX_BYTES) input.destroy(new BadRequestError('Archive exceeds the raw archive size limit'));
          });
          inputs.add(input);
          input.on('error', (error) => outputStream.destroy(error));
          input.on('close', () => inputs.delete(input));
          callback(null, input);
        });
      }
    }
    // Every entry is stored uncompressed with a known size. Yazl can calculate
    // the final ZIP64 length before streaming the entries.
    zip.end({ forceZip64Format: true, comment: '' }, onProgress && ((size?: number) => {
      if (size === undefined || size <= 0) return;
      totalBytes = size;
      onProgress(0, totalBytes);
    }));
    await writing;
    if (totalBytes !== undefined) onProgress?.(bytes, bytes);
  } catch (error) {
    outputStream.destroy(error instanceof Error ? error : new Error('ZIP export failed'));
    await writing.catch(() => {});
    throw error;
  } finally {
    stopped = true;
    for (const input of inputs) input.destroy();
    outputStream.destroy();
  }
}

export async function sendZip(plan: ZipPlan, res: Response, transferAcquired = false, signal?: AbortSignal): Promise<void> {
  const release = transferAcquired ? () => {} : acquireTransfer();
  try {
    zipPlanBytes(plan);
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${plan.filename}"`);
    const timeout = AbortSignal.timeout(env.HTTP_TRANSFER_TIMEOUT_MS);
    await writeZip(plan, res, env.REPO_UPLOAD_MAX_BYTES, signal ? AbortSignal.any([signal, timeout]) : timeout);
  } finally { release(); }
}
