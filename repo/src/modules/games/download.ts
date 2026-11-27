import { closeSync, createReadStream, fstatSync, openSync, type Stats } from 'node:fs';
import { Readable } from 'node:stream';
import type { Context } from 'hono';
import { NotFoundError } from '@/shared/errors';

type ParsedRange = { start: number; end: number } | 'invalid' | 'multi';

/**
 * Parse a single-range Range header. Multi-range requests are reported as
 * 'multi' so the caller can fall back to a full 200 response.
 */
function parseRange(header: string, size: number): ParsedRange {
  const trimmed = header.trim();
  if (trimmed.includes(',')) return 'multi';

  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return 'invalid';

  const startStr = match[1]!;
  const endStr = match[2]!;
  if (startStr === '' && endStr === '') return 'invalid';
  if (size === 0) return 'invalid';

  if (startStr === '') {
    const suffix = Number.parseInt(endStr, 10);
    if (suffix <= 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number.parseInt(startStr, 10);
  const end = endStr === '' ? size - 1 : Number.parseInt(endStr, 10);
  if (start >= size || start > end) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

function etagMatches(header: string, etag: string): boolean {
  return header
    .split(',')
    .map((tag) => tag.trim())
    .some((tag) => {
      if (tag === '*') return true;
      if (tag.startsWith('W/')) return tag.slice(2) === etag;
      return tag === etag;
    });
}

function sanitizeFilename(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  return safe.length > 0 ? safe : 'archive';
}

/**
 * Stream from an already-open raw file descriptor so the stat, size, and body
 * all refer to the same inode. The fd is closed when the stream ends; callers
 * must close it for non-streaming responses.
 *
 * A raw fd is used deliberately instead of a FileHandle: Bun registers
 * FileHandle in a FinalizationRegistry that closes the fd on GC, which crashes
 * the process when createReadStream has already closed it.
 */
function streamFromFd(
  filePath: string,
  fd: number,
  start?: number,
  end?: number,
): ReadableStream<Uint8Array> {
  const nodeStream =
    start === undefined
      ? createReadStream(filePath, { fd, autoClose: true })
      : createReadStream(filePath, { fd, autoClose: true, start, end });
  return Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
}

/**
 * Stream a zip attachment with ETag, Last-Modified, and byte-range support.
 */
export function streamZip(
  c: Context,
  filePath: string,
  id: string,
  name: string,
  sha256: string,
  resourceLabel = 'Game',
): Response {
  let fd: number;
  try {
    fd = openSync(filePath, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new NotFoundError(`${resourceLabel} archive not found`);
    }
    throw err;
  }

  let stats: Stats;
  try {
    stats = fstatSync(fd);
  } catch (err) {
    closeSync(fd);
    throw err;
  }

  if (!stats.isFile()) {
    closeSync(fd);
    throw new NotFoundError(`${resourceLabel} archive not found`);
  }

  const size = stats.size;
  const mtime = stats.mtime;
  const etag = `"${sha256}"`;
  const lastModified = mtime.toUTCString();
  const filename = `${sanitizeFilename(name)}-${id}.zip`;

  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${filename}"`,
    ETag: etag,
    'Last-Modified': lastModified,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };

  const ifNoneMatch = c.req.header('if-none-match');
  if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
    closeSync(fd);
    return new Response(null, {
      status: 304,
      headers: { ETag: etag, 'Last-Modified': lastModified },
    });
  }

  const ifModifiedSince = c.req.header('if-modified-since');
  if (ifModifiedSince && !ifNoneMatch) {
    const since = Date.parse(ifModifiedSince);
    if (
      !Number.isNaN(since) &&
      Math.floor(mtime.getTime() / 1000) <= Math.floor(since / 1000)
    ) {
      closeSync(fd);
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, 'Last-Modified': lastModified },
      });
    }
  }

  const range = c.req.header('range');
  if (range) {
    const parsed = parseRange(range, size);
    if (parsed === 'invalid') {
      closeSync(fd);
      return new Response(null, {
        status: 416,
        headers: { ...baseHeaders, 'Content-Range': `bytes */${size}` },
      });
    }
    if (parsed !== 'multi') {
      const length = parsed.end - parsed.start + 1;
      return new Response(streamFromFd(filePath, fd, parsed.start, parsed.end), {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${parsed.start}-${parsed.end}/${size}`,
          'Content-Length': String(length),
        },
      });
    }
  }

  return new Response(streamFromFd(filePath, fd), {
    status: 200,
    // Bun may send streamed responses as chunked and strip Content-Length.
    headers: { ...baseHeaders, 'Content-Length': String(size), 'X-Archive-Size': String(size) },
  });
}
