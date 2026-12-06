import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { ARTWORK_FIELDS, downloadArtwork } from './artwork-storage';
import { BadRequestError } from '@/shared/errors';
import { acquireTransferLease, assertTransferLease, type TransferLease } from '@/shared/utils/transfer-admission';
import type { ZipPlan } from '@/shared/utils/zip-export';
import { APP_ROOT, env } from '@/config';
import type { Game } from '../../db/schema';
import { prepareLibraryFiles, emptyLibraryFilesBundle, type PreparedLibraryFiles } from '@/modules/library-files/library-files.bundle';
import { version as appVersion } from '../../../package.json';

const UPLOADS_DIR = path.join(APP_ROOT, 'public', 'uploads');

const UPLOADS_URL_PREFIX = '/uploads/';

/** Game columns that store uploaded files. Other columns are never read from disk. */
export const GAME_FILE_FIELDS = new Set([
  'icon',
  'logo',
  'headerImage',
  'imageCard',
  'heroImage',
  'archive',
]);

/**
 * Resolve a stored /uploads/ URL to a local filesystem path.
 * Returns null if the URL is not a local upload path or escapes the uploads
 * directory (path traversal).
 */
export function resolveUploadPath(url: string, uploadsDir: string): string | null {
  if (!url.startsWith(UPLOADS_URL_PREFIX)) return null;
  const base = path.resolve(uploadsDir);
  const resolved = path.resolve(base, url.slice(UPLOADS_URL_PREFIX.length));
  // Reject the uploads directory itself as well as anything escaping it.
  if (resolved === base || !resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

/**
 * Detect if a field is a known file column holding a local upload path.
 */
function isLocalFileField(key: string, value: unknown): boolean {
  if (!GAME_FILE_FIELDS.has(key)) return false;
  if (typeof value !== 'string' || !value) return false;
  return value.startsWith(UPLOADS_URL_PREFIX);
}

export type GameExport = ZipPlan;

export interface ExportOptions {
  /** Base directory for resolving upload URLs to filesystem paths */
  uploadsDir?: string;
  artworkPaths?: Partial<Record<typeof ARTWORK_FIELDS[number], string>>;
  libraryFiles?: PreparedLibraryFiles;
  omitStatus?: boolean;
  manifestId?: string;
}

/** Own admission and temporary artwork until the last ZIP consumer has finished. */
export async function withPreparedGameExport<T>(game: Game, consume: (plan: GameExport, signal: AbortSignal) => Promise<T>, signal?: AbortSignal, existingLease?: TransferLease, exportOptions: Pick<ExportOptions, 'omitStatus' | 'manifestId'> = {}): Promise<T> {
  const lease = existingLease ?? acquireTransferLease();
  assertTransferLease(lease);
  let directory: string | undefined;
  const timeout = AbortSignal.timeout(env.REPO_UPLOAD_TIMEOUT_MS);
  const cancel = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const artworkPaths: ExportOptions['artworkPaths'] = {};
    const downloads = new Map<string, string>();
    for (const field of ARTWORK_FIELDS) {
      const value = game[field];
      if (!value || !/^https?:\/\//i.test(value)) continue;
      let file = downloads.get(value);
      if (!file) {
        directory ??= await fs.promises.mkdtemp(path.join(os.tmpdir(), 'lannexus-artwork-'));
        file = (await downloadArtwork(value, { directory, signal: cancel })).path;
        downloads.set(value, file);
      }
      artworkPaths[field] = file;
    }
    cancel.throwIfAborted();
    const libraryFiles = await prepareLibraryFiles('game', game.id);
    try {
      cancel.throwIfAborted();
      return await consume(exportGame(game, { artworkPaths, libraryFiles, ...exportOptions }), cancel);
    } finally {
      await libraryFiles.release();
    }
  } finally {
    try { if (directory) await fs.promises.rm(directory, { recursive: true, force: true }); }
    finally { if (!existingLease) lease.release(); }
  }
}

/**
 * Export a game as a ZIP archive containing:
 * - manifest.json: all game data from the DB (file fields replaced with relative paths)
 * - images/*: image files
 * - archive/*: game archive file (if present)
 *
 * The export is dynamic except for local pinned-revision provenance.
 */
export function exportGame(game: Game, options: ExportOptions = {}): GameExport {
  const uploadsDir = options.uploadsDir ?? UPLOADS_DIR;
  const entries: ZipPlan['entries'] = [];
  const imagesDir = 'images';
  const archiveDir = 'archive';

  // Build manifest dynamically from all game fields
  // File fields get replaced with relative paths inside the zip
  const manifest: Record<string, unknown> = { appVersion };

  for (const [key, value] of Object.entries(game)) {
    if (options.omitStatus && key === 'status') continue;
    if (key === 'sourceRepoGeneration' || key === 'sourceRevision' || key === 'sourceRevisionDigest') continue;

    const stagedPath = options.artworkPaths?.[key as typeof ARTWORK_FIELDS[number]];
    if (isLocalFileField(key, value) || stagedPath) {
      const url = value as string;
      const localPath = stagedPath ?? resolveUploadPath(url, uploadsDir);

      if (localPath && fs.existsSync(localPath)) {
        const ext = path.extname(localPath);
        const baseName = path.basename(localPath, ext);

        if (key === 'archive') {
          // Archive goes in archive/ directory
          const archiveName = `${baseName}${ext}`;
          entries.push({ name: `${archiveDir}/${archiveName}`, path: localPath });
          manifest[key] = `${archiveDir}/${archiveName}`;
        } else {
          // Images go in images/ directory
          const imageName = `${key}-${baseName}${ext}`;
          entries.push({ name: `${imagesDir}/${imageName}`, path: localPath });
          manifest[key] = `${imagesDir}/${imageName}`;
        }
      } else {
        throw new BadRequestError(`Export source file is missing: ${key}`);
      }
    } else {
      if (ARTWORK_FIELDS.includes(key as typeof ARTWORK_FIELDS[number]) && value) {
        throw new BadRequestError(`Artwork must be prepared before export: ${key}`);
      }
      // Non-file field — include directly (dynamic: new columns are auto-included)
      manifest[key] = value;
    }
  }

  if (options.manifestId !== undefined) manifest.id = options.manifestId;
  const libraryFiles = options.libraryFiles ?? emptyLibraryFilesBundle();
  manifest.libraryFiles = libraryFiles.manifest;
  entries.push(...libraryFiles.entries);
  // Add manifest to zip
  entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) });

  const safeName = game.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  return {
    entries,
    filename: `${safeName}-${game.id}.zip`,
  };
}
