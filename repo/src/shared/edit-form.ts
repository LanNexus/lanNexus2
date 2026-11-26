import { randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import Busboy from '@fastify/busboy';
import type { BusboyFileStream } from '@fastify/busboy';
import { AppError, InternalError, ValidationError } from '@/shared/errors';
import { MAX_ICON_BYTES } from './image-upload';

/**
 * Hard ceiling for the whole form body. Busboy enforces the per-part limits;
 * this bounds a request that stays inside them but is still larger than any
 * legitimate submission (a 5 MB icon plus one short text field).
 */
export const MAX_FORM_BODY_BYTES = MAX_ICON_BYTES + 16 * 1024;

export interface ParsedEditForm {
  name?: string;
  iconPath?: string;
  /** Temp directory holding any streamed upload; the caller owns cleanup. */
  uploadDir: string;
}

type TrackedFileStream = BusboyFileStream & { truncated?: boolean; bytesRead?: number };

interface ParserState {
  haveIcon: boolean;
  truncated: boolean;
  partLimit: boolean;
  fileStream: TrackedFileStream | null;
  writePromise: Promise<void> | null;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Streaming parser for the game-edit form. Writes the icon to a temp file while
 * busboy enforces hard file-size, field-count, and part-count limits, so chunked
 * or oversized bodies cannot buffer unbounded data in memory.
 *
 * Busboy stops consuming a part when it exceeds a size limit, which means its
 * drain callback may never fire. To stay responsive we enforce our own byte
 * ceiling here instead of waiting on busboy's backpressure. Stream events are
 * flushed between chunks so an observed file truncation wins over the total
 * body ceiling.
 *
 * The caller must remove `uploadDir` (typically in a finally block).
 */
export async function parseEditForm(
  request: Request,
  tmpDir: string,
): Promise<ParsedEditForm> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    throw new ValidationError('Expected multipart/form-data');
  }

  // Cheap early rejection when the declared length already exceeds the ceiling.
  const declaredLength = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_FORM_BODY_BYTES) {
    throw new ValidationError('Request body is too large');
  }

  let bb: ReturnType<typeof Busboy> | undefined;
  let state: ParserState | null = null;
  let uploadDir: string | null = null;
  let created = false;
  let writeError: unknown = null;
  let success = false;

  try {
    mkdirSync(tmpDir, { recursive: true });
    uploadDir = path.join(tmpDir, `edit-${randomUUID()}`);
    mkdirSync(uploadDir, { recursive: true });
    created = true;

    let parser: ReturnType<typeof Busboy>;
    try {
      parser = Busboy({
        headers: { 'content-type': contentType },
        limits: {
          files: 1,
          fileSize: MAX_ICON_BYTES,
          fields: 2,
          // Keep the field limit above the total-body ceiling so an over-long
          // text field cannot stall busboy's part consumer before our own
          // byte counter trips.
          fieldSize: MAX_FORM_BODY_BYTES,
          parts: 10,
        },
        // Bound the internal part buffer to the same ceiling.
        fileHwm: MAX_FORM_BODY_BYTES,
      });
    } catch (err) {
      throw new ValidationError(`Invalid multipart body: ${errorMessage(err)}`);
    }
    bb = parser;

    const result: ParsedEditForm = { uploadDir };
    state = {
      haveIcon: false,
      truncated: false,
      partLimit: false,
      fileStream: null,
      writePromise: null,
      reader: null,
    };

    parser.on('field', (fieldname, value) => {
      // Keep the first value of each expected field; duplicates are ignored.
      // fieldSize equals the body ceiling, so a field this long trips the
      // total-body check before busboy can truncate it.
      if (fieldname === 'name' && result.name === undefined) {
        result.name = value;
      }
    });

    parser.on('file', (fieldname, stream, _filename, _transferEncoding, _mimeType) => {
      const tracked = stream as TrackedFileStream;

      // Busboy forwards part-level parse errors to the current file stream.
      // Without a listener that would be an unhandled 'error' and crash the
      // process; the parser-level failure is surfaced through `finished`.
      stream.on('error', () => {
        /* handled by the parser's error/finish events */
      });

      const isDuplicate = fieldname !== 'icon' || state?.haveIcon === true;
      if (isDuplicate) {
        stream.on('limit', () => {
          if (!state || state.partLimit) return;
          state.partLimit = true;
          try {
            stream.destroy();
          } catch {
            /* ignore */
          }
          void state?.reader?.cancel().catch(() => undefined);
          parser.destroy(new ValidationError('Request body is too large'));
        });
        stream.resume();
        return;
      }
      if (!state) return;

      state.haveIcon = true;
      const iconPath = path.join(uploadDir as string, 'icon.bin');
      result.iconPath = iconPath;
      state.fileStream = tracked;

      stream.on('limit', () => {
        if (!state || state.truncated) return;
        state.truncated = true;
        try {
          stream.destroy();
        } catch {
          /* ignore */
        }
        // Stop reading the request body; the reader lock makes body.cancel()
        // unusable, so cancel through the reader itself.
        void state?.reader?.cancel().catch(() => undefined);
        parser.destroy(new ValidationError('Icon must be 5 MB or less'));
      });

      state.writePromise = pipeline(stream, createWriteStream(iconPath));
      state.writePromise.catch((err) => {
        writeError = err;
      });
    });

    const finished = new Promise<void>((resolve, reject) => {
      parser.on('finish', resolve);
      parser.on('error', (err: unknown) => reject(err));
      parser.on('filesLimit', () => reject(new ValidationError('Too many files')));
      parser.on('fieldsLimit', () => reject(new ValidationError('Too many form fields')));
      parser.on('partsLimit', () => reject(new ValidationError('Too many form parts')));
    });
    // Never leave this promise unhandled if busboy errors before we await it.
    finished.catch(() => undefined);

    if (!request.body) {
      throw new ValidationError('Empty request body');
    }

    const reader = request.body.getReader() as unknown as ReadableStreamDefaultReader<Uint8Array>;
    state.reader = reader;
    let total = 0;

    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
      bb?.destroy(new ValidationError('Request cancelled'));
    };
    request.signal.addEventListener('abort', onAbort, { once: true });

    try {
      let overCeiling = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        // Reject before buffering when the icon itself is already known to be
        // oversized; otherwise allow one chunk through so busboy can expose
        // the truncation evidence, then decide.
        const nextTotal = total + (value?.byteLength ?? 0);
        const iconEvidence = () =>
          !!state &&
          state.haveIcon &&
          (state.fileStream?.truncated === true ||
            (state.fileStream?.bytesRead ?? 0) > MAX_ICON_BYTES);

        if (nextTotal > MAX_FORM_BODY_BYTES && iconEvidence()) {
          throw new ValidationError('Icon must be 5 MB or less');
        }
        overCeiling = nextTotal > MAX_FORM_BODY_BYTES;
        total = nextTotal;

        try {
          parser.write(value);
        } catch (err) {
          throw err instanceof AppError ? err : new ValidationError('Invalid multipart body');
        }

        // Flush pending stream events so a file-limit signal is observed.
        await new Promise<void>((resolve) => setImmediate(resolve));

        if (state.truncated) {
          throw new ValidationError('Icon must be 5 MB or less');
        }
        if (overCeiling) {
          throw iconEvidence()
            ? new ValidationError('Icon must be 5 MB or less')
            : new ValidationError('Request body is too large');
        }
      }
    } finally {
      request.signal.removeEventListener('abort', onAbort);
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }

    parser.end();

    try {
      await finished;
    } catch (err) {
      throw err instanceof AppError ? err : new ValidationError('Invalid multipart body');
    }

    if (state.writePromise) await state.writePromise.catch(() => undefined);
    if (writeError) throw new InternalError();
    if (state.truncated) throw new ValidationError('Icon must be 5 MB or less');

    success = true;
    return result;
  } catch (err) {
    if (state?.truncated) {
      throw new ValidationError('Icon must be 5 MB or less');
    }
    if (state?.partLimit) {
      throw new ValidationError('Request body is too large');
    }
    if (err instanceof AppError) throw err;
    throw new ValidationError('Invalid multipart body');
  } finally {
    try {
      void state?.reader?.cancel().catch(() => undefined);
    } catch {
      /* ignore */
    }
    try {
      state?.fileStream?.destroy();
    } catch {
      /* ignore */
    }
    try {
      bb?.destroy();
    } catch {
      /* ignore */
    }
    if (state?.writePromise) await state.writePromise.catch(() => undefined);
    if (created && !success) {
      await rm(uploadDir as string, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
