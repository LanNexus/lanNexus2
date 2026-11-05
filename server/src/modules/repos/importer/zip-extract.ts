import path from 'node:path';
import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import yauzl from 'yauzl';
import {
  UPLOAD_DIR,
  ARCHIVE_UPLOAD_DIR,
  UPLOAD_BASE_URL,
  UPLOAD_ARCHIVE_BASE_URL,
} from '../../../middleware/upload';
import { BadRequestError } from '../../../shared/errors';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

export interface ExtractedRepoZip {
  /** Zip entry name -> local URL, for entries under images/. */
  images: Map<string, string>;
  /** Zip entry name -> local URL, for entries under archive/. */
  archives: Map<string, string>;
  /** Files written to disk, used for cleanup on failure. */
  writtenFiles: string[];
}

interface EntryKind {
  kind: 'image' | 'archive';
  ext: string;
}

/**
 * Classify a zip entry. Only `images/<file>` and `archive/<file>` with safe
 * single-segment names and allowlisted extensions are accepted. Everything
 * else (including manifest.json) is ignored.
 */
export function classifyRepoEntry(name: string): EntryKind | null {
  if (!name || name.includes('\0')) return null;
  if (name.startsWith('/') || name.includes('\\')) return null;
  if (/^[A-Za-z]:/.test(name)) return null;

  const parts = name.split('/');
  if (parts.length !== 2) return null;
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;

  const [directory, file] = parts as [string, string];
  if (file.startsWith('.') || !/^[A-Za-z0-9._-]+$/.test(file)) return null;

  const ext = path.extname(file).toLowerCase();
  if (directory === 'images' && IMAGE_EXTENSIONS.has(ext)) {
    return { kind: 'image', ext };
  }
  if (directory === 'archive' && ext === '.zip') {
    return { kind: 'archive', ext };
  }
  return null;
}

export interface ExtractRepoZipOptions {
  maxEntryBytes: number;
  /** Maximum combined decompressed size across all accepted entries. */
  maxTotalBytes?: number;
  /** Maximum number of accepted entries. */
  maxEntryCount?: number;
  /** Override the destination directories (used by tests). */
  dirs?: { images: string; archives: string };
}

/**
 * Extract the images and nested game archive from a repo export zip. Entries
 * stream to disk so multi-gigabyte archives are never buffered in memory.
 */
export async function extractRepoZip(
  zipPath: string,
  opts: ExtractRepoZipOptions,
): Promise<ExtractedRepoZip> {
  const imageDir = opts.dirs?.images ?? UPLOAD_DIR;
  const archiveDir = opts.dirs?.archives ?? ARCHIVE_UPLOAD_DIR;

  await mkdir(imageDir, { recursive: true });
  await mkdir(archiveDir, { recursive: true });

  const images = new Map<string, string>();
  const archives = new Map<string, string>();
  const writtenFiles: string[] = [];
  let totalWritten = 0;
  let entryCount = 0;

  const cleanup = () => Promise.allSettled(writtenFiles.map((file) => rm(file, { force: true })));

  return new Promise<ExtractedRepoZip>((resolve, reject) => {
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      void cleanup().finally(() => reject(err));
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      resolve({ images, archives, writtenFiles });
    };

    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        fail(new BadRequestError('Unable to read the repository archive'));
        return;
      }

      zipfile.on('error', fail);
      zipfile.on('end', succeed);
      zipfile.readEntry();

      zipfile.on('entry', (entry) => {
        const info = classifyRepoEntry(entry.fileName);
        if (!info) {
          zipfile.readEntry();
          return;
        }

        if (entry.uncompressedSize > opts.maxEntryBytes) {
          zipfile.close();
          fail(new BadRequestError('Repository archive contains an entry that is too large'));
          return;
        }

        entryCount += 1;
        if (opts.maxEntryCount !== undefined && entryCount > opts.maxEntryCount) {
          zipfile.close();
          fail(new BadRequestError('Repository archive contains too many entries'));
          return;
        }

        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            zipfile.close();
            fail(streamErr ?? new BadRequestError('Unable to read an entry in the repository archive'));
            return;
          }

          const destName = `${crypto.randomUUID()}${info.ext}`;
          const destDir = info.kind === 'image' ? imageDir : archiveDir;
          const destination = path.join(destDir, destName);
          // Track the destination immediately so a mid-stream failure still
          // cleans up the partial file.
          writtenFiles.push(destination);
          const output = createWriteStream(destination);
          let written = 0;
          let failed = false;

          readStream.on('error', (readErr) => {
            if (failed) return;
            failed = true;
            output.destroy();
            zipfile.close();
            fail(readErr);
          });

          output.on('error', (writeErr) => {
            if (failed) return;
            failed = true;
            readStream.destroy();
            zipfile.close();
            fail(writeErr);
          });

          readStream.on('data', (chunk: Buffer) => {
            if (failed) return;
            written += chunk.length;
            totalWritten += chunk.length;
            if (written > opts.maxEntryBytes) {
              failed = true;
              readStream.destroy();
              output.destroy();
              zipfile.close();
              fail(new BadRequestError('Repository archive contains an entry that is too large'));
              return;
            }
            if (opts.maxTotalBytes !== undefined && totalWritten > opts.maxTotalBytes) {
              failed = true;
              readStream.destroy();
              output.destroy();
              zipfile.close();
              fail(new BadRequestError('Repository archive exceeds the maximum total extracted size'));
            }
          });

          output.on('finish', () => {
            if (failed) return;
            const url =
              info.kind === 'image'
                ? `${UPLOAD_BASE_URL}/${destName}`
                : `${UPLOAD_ARCHIVE_BASE_URL}/${destName}`;
            if (info.kind === 'image') {
              images.set(entry.fileName, url);
            } else {
              archives.set(entry.fileName, url);
            }
            zipfile.readEntry();
          });

          readStream.pipe(output);
        });
      });
    });
  });
}
