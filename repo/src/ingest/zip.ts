import { createWriteStream } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import * as yauzl from 'yauzl';
import { AppError, ValidationError } from '@/shared/errors';
import { isSafeImageName } from '@/shared/images';
import { isSafeEntryName } from './paths';
import { LIBRARY_FILE_PATH, type LibraryFiles } from './library-files';

export interface ZipLimits {
  /** Maximum decompressed size of a single selected entry. */
  maxEntryBytes: number;
  /** Maximum actual decompressed bytes across selected entries in one pass. */
  maxTotalBytes: number;
  /** Maximum central-directory records, including skipped entries/directories. */
  maxEntries: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntryBytes: 536870912,
  maxTotalBytes: 2147483648,
  maxEntries: 1000,
};

export const MANIFEST_MAX_BYTES = 1_000_000;

/** Read only the central directory and explicitly selected entry ranges. ZIP64
 * offsets/sizes are handled by yauzl; nested archives are never inflated here. */
async function readZip(
  filePath: string,
  onEntry: (entry: yauzl.Entry, zip: yauzl.ZipFile, signal: AbortSignal) => Promise<void>,
  limits: ZipLimits,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  let zip: yauzl.ZipFile | undefined;
  let closed: Promise<void> | undefined;
  const abort = new AbortController();
  let activeEntry: Promise<void> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
      yauzl.open(filePath, {
        lazyEntries: true, autoClose: false, decodeStrings: false, validateEntrySizes: true,
      }, (err, value) => err ? reject(err) : resolve(value!));
    });
    const archive = zip;
    closed = new Promise<void>((resolve) => archive.once('close', resolve));
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      let records = 0;
      const names = new Set<string>();
      const fail = (err: unknown) => {
        abort.abort(err);
        reject(err);
      };
      onAbort = () => fail(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      archive.on('error', fail);
      archive.on('end', resolve);
      archive.on('entry', (entry: yauzl.Entry) => {
        if (abort.signal.aborted) return;
        records += 1;
        if (records > limits.maxEntries) {
          fail(new ValidationError('ZIP archive contains too many entries'));
          return;
        }
        try {
          // Decode without normalizing backslashes; reject unsafe outer records,
          // including records whose contents are not otherwise selected.
          entry.fileName = yauzl.getFileNameLowLevel(
            entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, true,
          );
          if (!isSafeEntryName(entry.fileName)) {
            throw new ValidationError('Unsafe path in ZIP archive');
          }
          const key = entry.fileName.replace(/\/$/, '');
          if (names.has(key)) {
            throw new ValidationError('ZIP archive contains duplicate entries');
          }
          names.add(key);
          if (entry.generalPurposeBitFlag & 0x41) {
            throw new ValidationError('Encrypted ZIP entries are not supported');
          }
          // Reject symlinks/special files even if not selected for extraction.
          const kind = (entry.externalFileAttributes >>> 16) & 0xf000;
          if (kind !== 0 && kind !== 0x8000 && kind !== 0x4000) {
            throw new ValidationError('Unsafe entry in ZIP archive');
          }
          const directory = entry.fileName.endsWith('/');
          if ((directory && kind === 0x8000) ||
              (!directory && (kind === 0x4000 || (entry.externalFileAttributes & 0x10) !== 0))) {
            throw new ValidationError('Invalid ZIP entry type');
          }
          activeEntry = onEntry(entry, archive, abort.signal);
          activeEntry.then(() => {
            if (!abort.signal.aborted) archive.readEntry();
          }, fail);
        } catch (err) {
          fail(err);
        }
      });
      if (archive.entryCount > limits.maxEntries) {
        fail(new ValidationError('ZIP archive contains too many entries'));
      } else {
        archive.readEntry();
      }
    });
  } catch (err) {
    signal?.throwIfAborted();
    if (err instanceof AppError) throw err;
    throw new ValidationError('Corrupt or unsupported ZIP archive');
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    // An abort may reject the central-directory loop before its active output
    // pipeline closes. Never let callers remove staging files before that close.
    await activeEntry?.catch(() => undefined);
    zip?.close();
    await closed;
  }
}

function openEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => err ? reject(err) : resolve(stream!));
  });
}

/** Both declared and actual byte counts are checked, before allocation/writing. */
function byteGuard(entry: yauzl.Entry, limits: ZipLimits, total: { bytes: number }): Transform {
  if (entry.uncompressedSize > limits.maxEntryBytes) {
    throw new ValidationError('ZIP archive contains an entry that is too large');
  }
  if (entry.uncompressedSize > limits.maxTotalBytes - total.bytes) {
    throw new ValidationError('ZIP archive exceeds the maximum total extracted size');
  }
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      total.bytes += chunk.length;
      if (bytes > limits.maxEntryBytes) {
        callback(new ValidationError('ZIP archive contains an entry that is too large'));
      } else if (total.bytes > limits.maxTotalBytes) {
        callback(new ValidationError('ZIP archive exceeds the maximum total extracted size'));
      } else {
        callback(null, chunk);
      }
    },
  });
}

export async function assertZipFile(filePath: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(4);
    const { bytesRead } = await handle.read(buffer, 0, 4, 0);
    signal?.throwIfAborted();
    if (bytesRead < 4) throw new ValidationError('Not a valid ZIP archive');
    const magic = buffer.toString('hex');
    if (magic !== '504b0304' && magic !== '504b0506' && magic !== '504b0708') {
      throw new ValidationError('Not a valid ZIP archive');
    }
  } finally {
    await handle.close();
  }
}

export async function readJsonEntry(
  filePath: string,
  entryName: string,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let found = false;
  const bounded = { ...limits, maxEntryBytes: Math.min(limits.maxEntryBytes, MANIFEST_MAX_BYTES) };
  const total = { bytes: 0 };
  await readZip(filePath, async (entry, zip, signal) => {
    if (entry.fileName !== entryName) return;
    if (found) throw new ValidationError(`ZIP archive contains duplicate ${entryName} entries`);
    found = true;
    const guard = byteGuard(entry, bounded, total);
    await pipeline(await openEntry(zip, entry), guard, async (source) => {
      for await (const chunk of source) chunks.push(Buffer.from(chunk));
    }, { signal });
  }, bounded, signal);
  signal?.throwIfAborted();
  return found ? Buffer.concat(chunks) : null;
}

export async function readManifest(
  filePath: string,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  return readJsonEntry(filePath, 'manifest.json', limits, signal);
}

export async function extractImages(
  filePath: string,
  outputDir: string,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
  signal?: AbortSignal,
): Promise<string[]> {
  return validateExportEntries(filePath, { imagesDir: outputDir, manifestBytes: 0 }, limits, signal);
}

/** Validate attachments without retaining their bytes. Images and the already
 * bounded manifest share the same actual selected-byte budget with attachments.
 * Unrelated nested game/server archives remain opaque and are never inflated. */
export async function validateExportEntries(
  filePath: string,
  options: { libraryFiles?: LibraryFiles; manifestBytes: number; imagesDir?: string },
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
  signal?: AbortSignal,
): Promise<string[]> {
  const names = new Set<string>();
  const expected = new Map(options.libraryFiles?.items.map((item) => [item.path, item]));
  const found = new Set<string>();
  const total = { bytes: options.manifestBytes };
  if (total.bytes > limits.maxTotalBytes) {
    throw new ValidationError('ZIP archive exceeds the maximum total extracted size');
  }
  await readZip(filePath, async (entry, zip, signal) => {
    if (entry.fileName === 'library-files' || entry.fileName.startsWith('library-files/')) {
      if (entry.fileName.endsWith('/')) {
        if (entry.fileName === 'library-files/' && entry.uncompressedSize === 0) return;
        throw new ValidationError('ZIP contains an invalid library file directory');
      }
      const descriptor = expected.get(entry.fileName);
      if (!LIBRARY_FILE_PATH.test(entry.fileName) || !descriptor || found.has(entry.fileName)) {
        throw new ValidationError('ZIP contains an undeclared or invalid library file entry');
      }
      if (entry.uncompressedSize !== descriptor.size) {
        throw new ValidationError('Library file size does not match its descriptor');
      }
      const guard = byteGuard(entry, limits, total);
      let actual = 0;
      await pipeline(await openEntry(zip, entry), guard, async (source) => {
        for await (const chunk of source) actual += chunk.length;
      }, { signal });
      if (actual !== descriptor.size) {
        throw new ValidationError('Library file size does not match its descriptor');
      }
      found.add(entry.fileName);
      return;
    }
    if (entry.fileName.endsWith('/')) return;
    if (!entry.fileName.startsWith('images/')) return;
    const name = entry.fileName.slice('images/'.length);
    if (!isSafeImageName(name)) return;
    if (names.has(name)) throw new ValidationError('ZIP archive contains duplicate image entries');
    names.add(name);
    const guard = byteGuard(entry, limits, total);
    if (options.imagesDir) {
      await mkdir(options.imagesDir, { recursive: true });
      // Exclusive creation also prevents following an existing output symlink.
      await pipeline(await openEntry(zip, entry), guard,
        createWriteStream(path.join(options.imagesDir, name), { flags: 'wx' }), { signal });
    } else {
      await pipeline(await openEntry(zip, entry), guard, async (source) => {
        for await (const _chunk of source) { /* Discard selected image bytes. */ }
      }, { signal });
    }
  }, limits, signal);
  signal?.throwIfAborted();
  if (found.size !== expected.size) {
    throw new ValidationError('ZIP is missing a declared library file entry');
  }
  return [...names];
}
