import { Unzip, UnzipInflate } from 'fflate';
import type { UnzipFile } from 'fflate';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { AppError, ValidationError } from '@/shared/errors';
import { isSafeImageName } from '@/shared/images';
import { isSafeEntryName } from './paths';

type FileHandler = (file: UnzipFile) => void;

export interface ZipLimits {
  /** Maximum decompressed size of a single entry. */
  maxEntryBytes: number;
  /** Maximum combined decompressed size across all started entries. */
  maxTotalBytes: number;
  /** Maximum number of started (decompressed) entries. */
  maxEntries: number;
}

/**
 * Defaults mirror the server's importer caps. They bound decompression so a
 * highly compressed archive cannot exhaust memory or disk (zip bomb).
 */
export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntryBytes: 536870912,
  maxTotalBytes: 2147483648,
  maxEntries: 1000,
};

/**
 * Stream a zip file through fflate's Unzip, invoking onFile for each entry.
 * Entries whose handler does not call file.start() are skipped without being
 * decompressed. Decompression is bounded by `limits`.
 */
async function readZip(
  filePath: string,
  onFile: FileHandler,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): Promise<void> {
  const unzip = new Unzip();
  unzip.register(UnzipInflate);

  let totalBytes = 0;
  let entryCount = 0;

  unzip.onfile = (file) => {
    const originalStart = file.start.bind(file);

    file.start = () => {
      entryCount += 1;
      if (entryCount > limits.maxEntries) {
        throw new ValidationError('ZIP archive contains too many entries');
      }

      let entryBytes = 0;
      const originalOndata = file.ondata;

      file.ondata = (err, data, final) => {
        if (err) {
          originalOndata?.(err, data, final);
          return;
        }
        const size = data?.length ?? 0;
        entryBytes += size;
        totalBytes += size;
        if (entryBytes > limits.maxEntryBytes) {
          throw new ValidationError('ZIP archive contains an entry that is too large');
        }
        if (totalBytes > limits.maxTotalBytes) {
          throw new ValidationError('ZIP archive exceeds the maximum total extracted size');
        }
        originalOndata?.(err, data, final);
      };

      return originalStart();
    };

    onFile(file);
  };

  const reader = Bun.file(filePath).stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        unzip.push(new Uint8Array(0), true);
        break;
      }
      unzip.push(value, false);
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new ValidationError('Corrupt or unsupported ZIP archive');
  } finally {
    // Cancel the underlying stream so a failed decompression does not leak
    // the file handle until garbage collection.
    await reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
}

/**
 * Assert that a file starts with a ZIP magic number. Cheap sanity check before
 * the more expensive manifest read.
 */
export async function assertZipFile(filePath: string): Promise<void> {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(4);
    const { bytesRead } = await handle.read(buffer, 0, 4, 0);
    if (bytesRead < 4) throw new ValidationError('Not a valid ZIP archive');
    const magic = buffer.toString('hex');
    if (magic !== '504b0304' && magic !== '504b0506' && magic !== '504b0708') {
      throw new ValidationError('Not a valid ZIP archive');
    }
  } finally {
    await handle.close();
  }
}

/**
 * Read the raw bytes of a single JSON entry from a zip, or null if absent.
 * Duplicate entries are rejected so a malformed archive cannot smuggle a
 * second manifest past the first.
 */
export async function readJsonEntry(
  filePath: string,
  entryName: string,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let found = false;

  await readZip(filePath, (file) => {
    if (file.name !== entryName) return;
    if (!isSafeEntryName(file.name)) {
      throw new ValidationError('Unsafe entry name in ZIP archive');
    }
    if (found) {
      throw new ValidationError(`ZIP archive contains duplicate ${entryName} entries`);
    }
    found = true;
    file.ondata = (err, data) => {
      if (err) throw new ValidationError('Corrupt or unsupported ZIP archive');
      chunks.push(data);
    };
    file.start();
  }, limits);

  if (!found) return null;
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}

/**
 * Read the raw bytes of `manifest.json` from a zip, or null if absent.
 */
export async function readManifest(
  filePath: string,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): Promise<Buffer | null> {
  return readJsonEntry(filePath, 'manifest.json', limits);
}

/**
 * Extract `images/*` entries from a zip into outputDir. Archive entries and
 * unsafe names are skipped. Returns the extracted filenames.
 */
export async function extractImages(
  filePath: string,
  outputDir: string,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): Promise<string[]> {
  const extracted: string[] = [];
  const openFds = new Map<string, number>();

  try {
    await readZip(filePath, (file) => {
      if (!file.name.startsWith('images/')) return;
      if (!isSafeEntryName(file.name)) return;

      const name = file.name.slice('images/'.length);
      if (!isSafeImageName(name)) return;

      mkdirSync(outputDir, { recursive: true });
      const outputPath = path.join(outputDir, name);
      const fd = openSync(outputPath, 'w');
      openFds.set(name, fd);
      extracted.push(name);

      file.ondata = (err, data, final) => {
        if (err) {
          closeSync(fd);
          openFds.delete(name);
          throw new ValidationError('Corrupt or unsupported ZIP archive');
        }
        try {
          writeSync(fd, data);
        } catch (writeErr) {
          closeSync(fd);
          openFds.delete(name);
          throw writeErr;
        }
        if (final) {
          closeSync(fd);
          openFds.delete(name);
        }
      };

      try {
        file.start();
      } catch (startErr) {
        closeSync(fd);
        openFds.delete(name);
        throw startErr;
      }
    }, limits);
  } catch (err) {
    // A limit violation throws from inside decompression, after the file was
    // opened. Close any descriptors that are still held before propagating.
    for (const fd of openFds.values()) {
      try {
        closeSync(fd);
      } catch {
        /* already closed */
      }
    }
    throw err;
  }

  return extracted;
}
