import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BadRequestError } from '../shared/errors';
import { APP_ROOT } from '../config';

export const UPLOAD_DIR = path.join(APP_ROOT, 'public', 'uploads', 'games');
export const ARCHIVE_UPLOAD_DIR = path.join(APP_ROOT, 'public', 'uploads', 'games', 'archives');

// Ensure upload directories exist at startup
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(ARCHIVE_UPLOAD_DIR, { recursive: true });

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

function fileFilter(_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) {
  if (ALLOWED_MIME.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new BadRequestError(`Invalid file type: ${file.mimetype}. Allowed: JPEG, PNG, WebP, GIF`));
  }
}

const ALLOWED_ARCHIVE_MIME = [
  'application/zip',
  'application/x-zip-compressed',
];

function archiveFileFilter(_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (ALLOWED_ARCHIVE_MIME.includes(file.mimetype) && ext === '.zip') {
    cb(null, true);
  } else {
    cb(new BadRequestError(`Invalid file type: ${file.mimetype}. Allowed: ZIP`));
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
  limits: { fileSize: 15 * 1024 * 1024 * 1024 }, // 15 GB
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

/** Resolve filesystem path from a stored archive URL. */
export function archiveUrlToPath(url: string): string | null {
  if (!url.startsWith(UPLOAD_ARCHIVE_BASE_URL + '/')) return null;
  const filename = url.slice(UPLOAD_ARCHIVE_BASE_URL.length + 1);
  if (!/^[a-zA-Z0-9_-]+\.zip$/.test(filename)) return null;
  return path.join(ARCHIVE_UPLOAD_DIR, filename);
}
