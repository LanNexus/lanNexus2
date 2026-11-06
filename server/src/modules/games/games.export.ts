import path from 'node:path';
import fs from 'node:fs';
import AdmZip from 'adm-zip';
import type { Game } from '../../db/schema';

const UPLOADS_DIR = path.join(process.cwd(), 'public', 'uploads');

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

export interface GameExport {
  /** ZIP file as a Buffer */
  buffer: Buffer;
  /** Suggested filename for the download */
  filename: string;
}

export interface ExportOptions {
  /** Base directory for resolving upload URLs to filesystem paths */
  uploadsDir?: string;
}

/**
 * Export a game as a ZIP archive containing:
 * - manifest.json: all game data from the DB (file fields replaced with relative paths)
 * - images/*: image files
 * - archive/*: game archive file (if present)
 *
 * The export is dynamic — any new columns added to the games table
 * are automatically included in the manifest.
 */
export function exportGame(game: Game, options: ExportOptions = {}): GameExport {
  const uploadsDir = options.uploadsDir ?? UPLOADS_DIR;
  const zip = new AdmZip();
  const imagesDir = 'images';
  const archiveDir = 'archive';

  // Build manifest dynamically from all game fields
  // File fields get replaced with relative paths inside the zip
  const manifest: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(game)) {
    if (isLocalFileField(key, value)) {
      const url = value as string;
      const localPath = resolveUploadPath(url, uploadsDir);

      if (localPath && fs.existsSync(localPath)) {
        const ext = path.extname(localPath);
        const baseName = path.basename(localPath, ext);

        if (key === 'archive') {
          // Archive goes in archive/ directory
          const archiveName = `${baseName}${ext}`;
          zip.addFile(`${archiveDir}/${archiveName}`, fs.readFileSync(localPath));
          manifest[key] = `${archiveDir}/${archiveName}`;
        } else {
          // Images go in images/ directory
          const imageName = `${key}-${baseName}${ext}`;
          zip.addFile(`${imagesDir}/${imageName}`, fs.readFileSync(localPath));
          manifest[key] = `${imagesDir}/${imageName}`;
        }
      } else {
        // File referenced in DB but missing from disk — keep original URL
        manifest[key] = value;
      }
    } else {
      // Non-file field — include directly (dynamic: new columns are auto-included)
      manifest[key] = value;
    }
  }

  // Add manifest to zip
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));

  const safeName = game.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  return {
    buffer: zip.toBuffer(),
    filename: `${safeName}-${game.id}.zip`,
  };
}
