import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import Busboy from '@fastify/busboy';
import type { BusboyFileStream } from '@fastify/busboy';
import { ValidationError } from '@/shared/errors';

export interface UploadedFile {
  filePath: string;
  originalName: string;
  mimeType: string;
}

/**
 * Stream a multipart/form-data request body to a temp file. Uses busboy so the
 * upload never buffers in memory, regardless of size. `maxFileBytes` bounds
 * the accepted file; oversized bodies are rejected without being stored.
 */
export async function parseMultipart(
  request: Request,
  tmpDir: string,
  maxFileBytes: number = Infinity,
): Promise<UploadedFile> {
  const contentType = request.headers.get('content-type') ?? '';
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (mediaType !== 'multipart/form-data') {
    throw new ValidationError('Expected multipart/form-data');
  }

  // Reject obviously oversized bodies before streaming them to disk. The
  // header is optional (chunked uploads omit it), so this is a fast path only.
  // The body includes multipart boundaries and fields, so this is deliberately
  // conservative; the precise per-file cap is enforced by busboy below.
  const declaredLength = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > maxFileBytes) {
    throw new ValidationError('Request body exceeds the maximum allowed upload size');
  }

  mkdirSync(tmpDir, { recursive: true });
  const uploadDir = path.join(tmpDir, `upload-${randomUUID()}`);
  mkdirSync(uploadDir, { recursive: true });

  let bb: ReturnType<typeof Busboy>;
  try {
    bb = Busboy({
      headers: { 'content-type': contentType },
      limits: { files: 1, fields: 20, parts: 100, fileSize: maxFileBytes },
    });
  } catch (err) {
    throw new ValidationError(
      `Invalid multipart body: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const writer: {
    uploaded: UploadedFile | null;
    writePromise: Promise<void> | null;
    fileStream: BusboyFileStream | null;
  } = { uploaded: null, writePromise: null, fileStream: null };

  bb.on('file', (fieldname, stream, filename, _transferEncoding, mimeType) => {
    if (fieldname !== 'file' || writer.uploaded) {
      stream.resume();
      return;
    }
    const filePath = path.join(uploadDir, 'upload.zip');
    writer.uploaded = { filePath, originalName: filename || 'upload.zip', mimeType };
    writer.fileStream = stream;
    writer.writePromise = pipeline(stream, createWriteStream(filePath));
    // Avoid an unhandled rejection if the pipeline fails before we await it.
    writer.writePromise.catch(() => undefined);
  });

  const finished = new Promise<void>((resolve, reject) => {
    bb.on('finish', () => resolve());
    bb.on('error', (err: unknown) => reject(err));
    bb.on('filesLimit', () => reject(new ValidationError('Too many files')));
    bb.on('fieldsLimit', () => reject(new ValidationError('Too many form fields')));
    bb.on('partsLimit', () => reject(new ValidationError('Too many parts')));
  });
  // Never leave this promise unhandled if busboy errors before we await it.
  finished.catch(() => undefined);

  if (!request.body) {
    throw new ValidationError('Empty request body');
  }

  const body = Readable.fromWeb(request.body as ReadableStream<Uint8Array>);
  try {
    for await (const chunk of body) {
      // Honor backpressure so busboy's internal buffers stay bounded.
      if (!bb.write(chunk)) {
        await new Promise<void>((resolve) => bb.once('drain', resolve));
      }
    }
    bb.end();
  } catch (err) {
    bb.destroy(err instanceof Error ? err : new Error(String(err)));
    throw err;
  }

  try {
    await finished;
  } catch (err) {
    // Stop the writer and wait for it to settle before the temp dir is removed.
    try {
      bb.destroy();
    } catch {
      /* ignore */
    }
    try {
      writer.fileStream?.destroy();
    } catch {
      /* ignore */
    }
    if (writer.writePromise) await writer.writePromise.catch(() => undefined);
    throw err;
  }

  if (writer.writePromise) await writer.writePromise;

  // busboy truncates oversized files instead of failing the stream, so the
  // only reliable signal is the `truncated` flag on the file stream.
  if (writer.fileStream?.truncated) {
    throw new ValidationError('File exceeds the maximum allowed size');
  }

  if (!writer.uploaded) {
    throw new ValidationError('No file uploaded (field "file" is required)');
  }
  return writer.uploaded;
}
