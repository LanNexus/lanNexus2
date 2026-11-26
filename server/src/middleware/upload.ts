import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BadRequestError } from '../shared/errors';
import { APP_ROOT, env } from '../config';

export const UPLOAD_DIR = path.join(APP_ROOT, 'public', 'uploads', 'games');
export const ARCHIVE_UPLOAD_DIR = path.join(APP_ROOT, 'public', 'uploads', 'games', 'archives');
export const SERVER_ARCHIVE_UPLOAD_DIR = path.join(APP_ROOT, 'public', 'uploads', 'servers', 'archives');
export const SERVER_CONFIG_UPLOAD_DIR = path.join(APP_ROOT, 'public', 'uploads', 'servers', 'configs');
export const SERVER_IMPORT_UPLOAD_DIR = path.join(APP_ROOT, 'tmp', 'server-imports');

// Ensure upload directories exist at startup
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(ARCHIVE_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(SERVER_ARCHIVE_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(SERVER_CONFIG_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(SERVER_IMPORT_UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const name = crypto.randomUUID();
    cb(null, `${name}${ext}`);
  },
});

// Always store archives with .zip extension regardless of upload name — prevents stored XSS via HTML/SVG
const archiveStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, ARCHIVE_UPLOAD_DIR);
  },
  filename: (_req, _file, cb) => {
    const name = crypto.randomUUID();
    cb(null, `${name}.zip`);
  },
});

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

/** Safe content type for a whitelist of image extensions. */
export const EXTENSION_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function fileFilter(_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) {
  const ext = path.extname(file.originalname).toLowerCase();
  // Require both an allowed MIME type and a matching extension so a labelled
  // HTML upload cannot be stored with a renderable name.
  if (ALLOWED_MIME.includes(file.mimetype) && IMAGE_EXTENSIONS.has(ext)) {
    cb(null, true);
  } else {
    cb(new BadRequestError(`Invalid file type: ${file.mimetype}. Allowed: JPEG, PNG, WebP, GIF`));
  }
}

function archiveFileFilter(_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) {
  // Require a .zip extension only; many clients send application/octet-stream.
  // The controller verifies the ZIP magic bytes, which is the real check.
  const ext = path.extname(file.originalname).toLowerCase();
  if (ext === '.zip') {
    cb(null, true);
  } else {
    cb(new BadRequestError('Invalid file type. Allowed: ZIP'));
  }
}

export const uploadImage = multer({
  storage,
  fileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB per file
});

export const uploadArchive = multer({
  storage: archiveStorage,
  fileFilter: archiveFileFilter,
  limits: { fileSize: env.ARCHIVE_UPLOAD_MAX_BYTES },
});

// Server archives live in their own directory so a game archive can never be
// aliased (and unlinked) through a server row.
const serverArchiveStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, SERVER_ARCHIVE_UPLOAD_DIR);
  },
  filename: (_req, _file, cb) => {
    cb(null, `${crypto.randomUUID()}.zip`);
  },
});

export const uploadServerArchive = multer({
  storage: serverArchiveStorage,
  fileFilter: archiveFileFilter,
  limits: { fileSize: env.ARCHIVE_UPLOAD_MAX_BYTES },
});

const serverConfigStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, SERVER_CONFIG_UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    // Keep only ASCII alphanumerics in the extension so the stored name always
    // matches serverConfigUrlToPath's resolver (and can be cleaned up later).
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9]/g, '');
    cb(null, `${crypto.randomUUID()}${ext ? `.${ext}` : ''}`);
  },
});

// Server config files are downloaded by agents during install. Any file type
// is allowed; they are served with Content-Disposition: attachment.
export const uploadServerConfig = multer({
  storage: serverConfigStorage,
  limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB
});

// Import zips are temporary: they are extracted by the controller and deleted.
const serverImportStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, SERVER_IMPORT_UPLOAD_DIR);
  },
  filename: (_req, _file, cb) => {
    cb(null, `${crypto.randomUUID()}.zip`);
  },
});

export const uploadServerImport = multer({
  storage: serverImportStorage,
  limits: { fileSize: env.SERVER_IMPORT_MAX_BYTES },
});

// Direct game imports reuse the bounded repo outer-ZIP cap and temporary storage.
export const uploadGameImport = multer({
  storage: serverImportStorage,
  limits: { fileSize: env.REPO_IMPORT_MAX_BYTES, files: 1, fields: 0, parts: 1 },
});

/**
 * Middleware to handle multer errors and convert them to BadRequestError.
 * Multer calls next(err) on errors (e.g., file too large) which bypasses the global error handler.
 */
export function handleMulterError(err: unknown, _req: Request, res: Response, next: NextFunction) {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      next(new BadRequestError('File too large'));
    } else if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      next(new BadRequestError('Unexpected field name for file upload'));
    } else {
      next(new BadRequestError(`Upload error: ${err.message}`));
    }
  } else if (err) {
    next(err);
  } else {
    next();
  }
}

/** The public URL path for an uploaded file. */
export const UPLOAD_BASE_URL = '/uploads/games';

/** The public URL path for an uploaded archive. */
export const UPLOAD_ARCHIVE_BASE_URL = '/uploads/games/archives';

/** The public URL path for an uploaded server archive. */
export const UPLOAD_SERVER_ARCHIVE_BASE_URL = '/uploads/servers/archives';

/** The public URL path for an uploaded server config file. */
export const UPLOAD_SERVER_CONFIG_BASE_URL = '/uploads/servers/configs';

/** Resolve only a bare local image URL with an allowed filename and extension. */
export function imageUrlToPath(url: string): string | null {
  if (!url.startsWith(UPLOAD_BASE_URL + '/')) return null;
  const filename = url.slice(UPLOAD_BASE_URL.length + 1);
  if (!/^[a-zA-Z0-9_-]+\.(?:jpe?g|png|webp|gif)(?![\s\S])/i.test(filename)) return null;
  return path.join(UPLOAD_DIR, filename);
}

/** Resolve filesystem path from a stored game archive URL. */
export function archiveUrlToPath(url: string): string | null {
  if (!url.startsWith(UPLOAD_ARCHIVE_BASE_URL + '/')) return null;
  const filename = url.slice(UPLOAD_ARCHIVE_BASE_URL.length + 1);
  if (!/^[a-zA-Z0-9_-]+\.zip(?![\s\S])/.test(filename)) return null;
  return path.join(ARCHIVE_UPLOAD_DIR, filename);
}

/** Resolve filesystem path from a stored server archive URL. */
export function serverArchiveUrlToPath(url: string): string | null {
  if (!url.startsWith(UPLOAD_SERVER_ARCHIVE_BASE_URL + '/')) return null;
  const filename = url.slice(UPLOAD_SERVER_ARCHIVE_BASE_URL.length + 1);
  if (!/^[a-zA-Z0-9_-]+\.zip(?![\s\S])/.test(filename)) return null;
  return path.join(SERVER_ARCHIVE_UPLOAD_DIR, filename);
}

/** Resolve filesystem path from a stored server config URL. */
export function serverConfigUrlToPath(url: string): string | null {
  if (!url.startsWith(UPLOAD_SERVER_CONFIG_BASE_URL + '/')) return null;
  const filename = url.slice(UPLOAD_SERVER_CONFIG_BASE_URL.length + 1);
  // Reject dot segments and anything that is not a UUID-ish name + extension.
  if (!/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9]+)?(?![\s\S])/.test(filename)) return null;
  return path.join(SERVER_CONFIG_UPLOAD_DIR, filename);
}
