import { mkdtemp, rm, stat, statfs } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { env } from '@/config';
import { writeZip, type ZipPlan } from '@/shared/utils/zip-export';
import { acquireTransfer } from '@/shared/utils/transfer-admission';
import { safeFetch } from './importer/remote-fetch';
import { AppError, ServiceUnavailableError } from '@/shared/errors';

export class RepoUploadTooLargeError extends AppError {
  readonly statusCode = 413;
  readonly code = 'REPO_UPLOAD_TOO_LARGE';

  constructor() {
    super('The repository rejected this upload (HTTP 413). Increase the upload size limit on the repository or its reverse proxy.');
  }
}

export interface RepoUploadProgress {
  sentBytes: number;
  totalBytes: number;
  estimatedSeconds: number | null;
}

export interface RepoUploadPreparation {
  writtenBytes: number;
  totalBytes: number;
  estimatedSeconds: number | null;
}

export interface UploadProgressOptions {
  onPhase?: (phase: 'uploading' | 'finalizing') => void;
  onProgress?: (progress: RepoUploadProgress) => void;
  onPreparation?: (progress: RepoUploadPreparation) => void;
}

function trackProgress(report: (bytes: number, totalBytes: number, estimatedSeconds: number | null) => void) {
  const started = performance.now();
  let lastReport = started;
  return (bytes: number, totalBytes: number) => {
    const now = performance.now();
    if (bytes > 0 && bytes < totalBytes && now - lastReport < 500) return;
    lastReport = now;
    const estimatedSeconds = bytes === totalBytes ? 0
      : bytes > 0 && now - started >= 1000
        ? Math.ceil(((totalBytes - bytes) / bytes) * ((now - started) / 1000))
        : null;
    report(bytes, totalBytes, estimatedSeconds);
  };
}

/** Stage once on private disk, then open a fresh bounded stream for each redirect. */
export async function uploadZip(url: string, plan: ZipPlan, headers: Record<string, string>, cancelSignal?: AbortSignal, transferAcquired = false, progress: UploadProgressOptions = {}): Promise<Response> {
  const release = transferAcquired ? () => {} : acquireTransfer();
  let directory: string | undefined;
  try {
    directory = await mkdtemp(path.join(os.tmpdir(), 'lannexus-export-'));
    const file = path.join(directory, 'export.zip');
    const expectedBytes = (await Promise.all(plan.entries.map(async entry => 'data' in entry ? entry.data.length : (await stat(entry.path)).size))).reduce((sum, bytes) => sum + bytes, 0) + plan.entries.length * 1024 + 1024;
    const disk = await statfs(directory);
    if (expectedBytes > disk.bavail * disk.bsize) throw new ServiceUnavailableError('Insufficient free disk space to stage the export');
    const timeout = AbortSignal.timeout(env.REPO_UPLOAD_TIMEOUT_MS);
    const signal = cancelSignal ? AbortSignal.any([timeout, cancelSignal]) : timeout;
    const onPreparation = progress.onPreparation;
    const reportPreparation = onPreparation && trackProgress((writtenBytes, totalBytes, estimatedSeconds) => {
      onPreparation({ writtenBytes, totalBytes, estimatedSeconds });
    });
    await writeZip(plan, createWriteStream(file, { flags: 'wx', mode: 0o600 }), env.REPO_UPLOAD_MAX_BYTES, signal, reportPreparation);
    const boundary = `lannexus-${randomUUID()}`;
    const filename = plan.filename.replace(/[^A-Za-z0-9._-]/g, '_');
    const prefix = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/zip\r\n\r\n`);
    const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
    const totalBytes = prefix.length + (await stat(file)).size + suffix.length;
    const response = await safeFetch(url, {
      method: 'POST',
      timeoutMs: env.REPO_UPLOAD_TIMEOUT_MS,
      signal,
      denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
      // An early redirect/rejection may leave an unfinished request body. Never
      // reuse that connection for a replay (Bun otherwise can return HTTP 400).
      headers: { ...headers, connection: 'close', 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': String(totalBytes) },
      bodyFactory() {
        progress.onPhase?.('uploading');
        // Each permitted redirect opens a fresh stream and restarts its byte count.
        const onProgress = progress.onProgress;
        const report = onProgress && trackProgress((sentBytes, totalBytes, estimatedSeconds) => {
          onProgress({ totalBytes, sentBytes, estimatedSeconds });
        });
        report?.(0, totalBytes);
        const input = createReadStream(file);
        const body = Readable.from((async function* () {
          yield prefix;
          let sentBytes = prefix.length;
          try {
            for await (const chunk of input) {
              yield chunk;
              if (!report) continue;
              sentBytes += chunk.length;
              report(sentBytes, totalBytes);
            }
          } finally {
            input.destroy();
          }
          yield suffix;
          report?.(totalBytes, totalBytes);
        })());
        return { body: Readable.toWeb(body) as ReadableStream<Uint8Array>, async dispose() {
          const closed = Promise.allSettled([finished(input), finished(body)]);
          input.destroy(); body.destroy();
          await closed;
        } };
      },
    });
    if (response.status === 413) {
      await response.body?.cancel().catch(() => {});
      throw new RepoUploadTooLargeError();
    }
    return response;
  } finally {
    try { if (directory) await rm(directory, { recursive: true, force: true }); }
    finally { release(); }
  }
}
