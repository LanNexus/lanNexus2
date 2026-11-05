import { Unzip, UnzipInflate } from 'fflate';
import type { UnzipFile } from 'fflate';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import path from 'node:path';
import { AppError, ValidationError } from '@/shared/errors';
import { isSafeImageName } from '@/shared/images';
import { isSafeEntryName } from './paths';

type FileHandler = (file: UnzipFile) => void;

/**
 * Stream a zip file through fflate's Unzip, invoking onFile for each entry.
 * Entries whose handler does not call file.start() are skipped without being
 * decompressed.
 */
async function readZip(filePath: string, onFile: FileHandler): Promise<void> {
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.onfile = onFile;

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
    reader.releaseLock();
  }
}

/**
 * Read the raw bytes of `manifest.json` from a zip, or null if absent.
 */
export async function readManifest(filePath: string): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let found = false;

  await readZip(filePath, (file) => {
    if (file.name !== 'manifest.json') return;
    if (!isSafeEntryName(file.name)) {
      throw new ValidationError('Unsafe entry name in ZIP archive');
    }
    found = true;
    file.ondata = (err, data) => {
      if (err) throw new ValidationError('Corrupt or unsupported ZIP archive');
      chunks.push(data);
    };
    file.start();
  });

  if (!found) return null;
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}

/**
 * Extract `images/*` entries from a zip into outputDir. Archive entries and
 * unsafe names are skipped. Returns the extracted filenames.
 */
export async function extractImages(filePath: string, outputDir: string): Promise<string[]> {
  const extracted: string[] = [];
  await readZip(filePath, (file) => {
    if (!file.name.startsWith('images/')) return;
    if (!isSafeEntryName(file.name)) return;

    const name = file.name.slice('images/'.length);
    if (!isSafeImageName(name)) return;

    mkdirSync(outputDir, { recursive: true });
    const outputPath = path.join(outputDir, name);
    const fd = openSync(outputPath, 'w');
    extracted.push(name);

    file.ondata = (err, data, final) => {
      if (err) {
        closeSync(fd);
        throw new ValidationError('Corrupt or unsupported ZIP archive');
      }
      try {
        writeSync(fd, data);
      } catch (writeErr) {
        closeSync(fd);
        throw writeErr;
      }
      if (final) closeSync(fd);
    };

    try {
      file.start();
    } catch (startErr) {
      closeSync(fd);
      throw startErr;
    }
  });

  return extracted;
}
