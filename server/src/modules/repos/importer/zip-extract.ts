import path from 'node:path';
import crypto from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { UPLOAD_DIR, ARCHIVE_UPLOAD_DIR, UPLOAD_BASE_URL, UPLOAD_ARCHIVE_BASE_URL } from '@/middleware/upload';
import { readZip } from '@/shared/utils/zip-reader';
import { env } from '@/config';
import { BadRequestError } from '@/shared/errors';
import { extractLibraryFile, type ExtractedLibraryFile } from '@/modules/library-files/library-files.bundle';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

export interface ExtractedRepoZip {
  images: Map<string, string>;
  archives: Map<string, string>;
  writtenFiles: string[];
  totalBytes?: number;
  manifest?: unknown;
  libraryFiles: ExtractedLibraryFile[];
}

interface EntryKind { kind: 'image' | 'archive'; ext: string }

export function classifyRepoEntry(name: string): EntryKind | null {
  if (!name || name.includes('\0') || name.startsWith('/') || name.includes('\\') || /^[A-Za-z]:/.test(name)) return null;
  const parts = name.split('/');
  if (parts.length !== 2 || parts.some(part => !part || part === '.' || part === '..')) return null;
  const [directory, file] = parts as [string, string];
  if (file.startsWith('.') || !/^[A-Za-z0-9._-]+$/.test(file)) return null;
  const ext = path.extname(file).toLowerCase();
  if (directory === 'images' && IMAGE_EXTENSIONS.has(ext)) return { kind: 'image', ext };
  if (directory === 'archive' && ext === '.zip') return { kind: 'archive', ext };
  return null;
}

export interface ExtractRepoZipOptions {
  maxEntryBytes: number;
  /** All entries, including unrecognized content, consume the budget. */
  maxTotalBytes?: number;
  maxEntryCount?: number;
  dirs?: { images: string; archives: string };
  signal?: AbortSignal;
}

export async function extractRepoZip(zipPath: string, opts: ExtractRepoZipOptions): Promise<ExtractedRepoZip> {
  const imageDir = opts.dirs?.images ?? UPLOAD_DIR;
  const archiveDir = opts.dirs?.archives ?? ARCHIVE_UPLOAD_DIR;
  await mkdir(imageDir, { recursive: true });
  await mkdir(archiveDir, { recursive: true });
  const images = new Map<string, string>();
  const archives = new Map<string, string>();
  const writtenFiles: string[] = [];
  const libraryFiles: ExtractedLibraryFile[] = [];
  let manifest: unknown;
  try {
    const { totalBytes } = await readZip(zipPath, {
      maxEntryBytes: opts.maxEntryBytes,
      maxTotalBytes: opts.maxTotalBytes ?? opts.maxEntryBytes,
      maxEntries: opts.maxEntryCount ?? 1000,
      signal: opts.signal,
    }, async (source) => {
      const name = source.entry.fileName;
      // Metadata is small even when the caller obtains its manifest separately.
      if (name === 'manifest.json') {
        try { manifest = JSON.parse((await source.readSmall(1_000_000)).toString('utf8')); }
        catch { throw new BadRequestError('Invalid manifest.json'); }
        return;
      }
      const libraryFile = await extractLibraryFile(source, writtenFiles);
      if (libraryFile) { libraryFiles.push(libraryFile); return; }
      const info = classifyRepoEntry(name);
      if (!info) return;
      const destName = `${crypto.randomUUID()}${info.ext}`;
      const destination = path.join(info.kind === 'image' ? imageDir : archiveDir, destName);
      await source.extract(destination, info.kind === 'archive' ? Math.min(opts.maxEntryBytes, env.ARCHIVE_UPLOAD_MAX_BYTES) : opts.maxEntryBytes, () => writtenFiles.push(destination));
      const urls = info.kind === 'image' ? images : archives;
      urls.set(name, `${info.kind === 'image' ? UPLOAD_BASE_URL : UPLOAD_ARCHIVE_BASE_URL}/${destName}`);
    });
    return { images, archives, writtenFiles, totalBytes, manifest, libraryFiles };
  } catch (error) {
    await Promise.allSettled(writtenFiles.map(file => rm(file, { force: true })));
    throw error;
  }
}
