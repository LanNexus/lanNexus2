import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import path from 'node:path';
import Busboy from '@fastify/busboy';
import type { BusboyFileStream } from '@fastify/busboy';
import { ValidationError } from '@/shared/errors';

export interface UploadedFile {
  filePath: string;
  originalName: string;
  mimeType: string;
}

/** File bytes and the multipart envelope have separate limits. */
export const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

export async function parseMultipart(
  request: Request,
  tmpDir: string,
  maxFileBytes: number = Infinity,
): Promise<UploadedFile> {
  const contentType = request.headers.get('content-type') ?? '';
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (mediaType !== 'multipart/form-data') throw new ValidationError('Expected multipart/form-data');
  if (!request.body) throw new ValidationError('Empty request body');
  const maxBodyBytes = maxFileBytes + MULTIPART_OVERHEAD_BYTES;
  const declaredLength = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
    throw new ValidationError('Request body exceeds the maximum allowed upload size');
  }

  let bb: ReturnType<typeof Busboy>;
  try {
    bb = Busboy({
      headers: { 'content-type': contentType },
      // Busboy emits limit at equality. One extra byte permits an exactly-full
      // file, while still aborting immediately on the first excessive byte.
      limits: { files: 1, fields: 20, parts: 100, fileSize: maxFileBytes + 1 },
    });
  } catch (err) {
    throw new ValidationError(`Invalid multipart body: ${err instanceof Error ? err.message : String(err)}`);
  }

  const uploadDir = path.join(tmpDir, `upload-${randomUUID()}`);
  await mkdir(uploadDir, { recursive: true });
  const body = Readable.fromWeb(request.body as ReadableStream<Uint8Array>);
  const abort = new AbortController();
  const writer: {
    uploaded: UploadedFile | null;
    promise: Promise<void> | null;
    stream: BusboyFileStream | null;
  } = { uploaded: null, promise: null, stream: null };
  let failure: Error | undefined;
  const fail = (err: unknown) => {
    failure ??= err instanceof Error ? err : new Error(String(err));
    abort.abort();
  };
  const onAbort = () => fail(new ValidationError('Upload cancelled'));
  request.signal.addEventListener('abort', onAbort, { once: true });

  bb.on('file', (fieldname, stream, filename, _transferEncoding, mimeType) => {
    if (fieldname !== 'file' || writer.uploaded) {
      // Busboy forwards part-level parse errors to the current file stream;
      // consume them here so they cannot become an unhandled 'error' event.
      stream.on('error', () => {
        /* failure is surfaced through the `failure` channel */
      });
      stream.resume();
      fail(new ValidationError('Expected a single file in field "file"'));
      return;
    }
    const filePath = path.join(uploadDir, 'upload.zip');
    writer.uploaded = { filePath, originalName: filename || 'upload.zip', mimeType };
    writer.stream = stream;
    stream.once('limit', () => fail(new ValidationError('File exceeds the maximum allowed size')));
    writer.promise = pipeline(stream, createWriteStream(filePath, { flags: 'wx' }), { signal: abort.signal });
    writer.promise.catch(fail);
  });
  bb.on('filesLimit', () => fail(new ValidationError('Too many files')));
  bb.on('fieldsLimit', () => fail(new ValidationError('Too many form fields')));
  bb.on('partsLimit', () => fail(new ValidationError('Too many parts')));
  bb.on('field', (_name, _value, _nameTruncated, valueTruncated) => {
    if (valueTruncated) fail(new ValidationError('Form field exceeds the maximum allowed size'));
  });

  let bytes = 0;
  const envelope = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      callback(bytes > maxBodyBytes
        ? new ValidationError('Request body exceeds the maximum allowed upload size') : null, chunk);
    },
  });
  try {
    if (request.signal.aborted) onAbort();
    await pipeline(body, envelope, bb, { signal: abort.signal });
    if (writer.promise) await writer.promise;
    if (failure) throw failure;
    if (writer.stream?.truncated) throw new ValidationError('File exceeds the maximum allowed size');
    if (!writer.uploaded) throw new ValidationError('No file uploaded (field "file" is required)');
    return writer.uploaded;
  } catch (err) {
    fail(err);
    // Cancellation destroys source/parser/writer; wait for the writer's close
    // before unlinking, including parse errors and request-body read failures.
    body.destroy();
    bb.destroy();
    writer.stream?.destroy();
    if (writer.promise) await writer.promise.catch(() => undefined);
    await rm(uploadDir, { recursive: true, force: true });
    if (failure instanceof ValidationError) throw failure;
    throw new ValidationError('Invalid or interrupted multipart body');
  } finally {
    request.signal.removeEventListener('abort', onAbort);
  }
}
