import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import type { RequestHandler } from 'express';
import { BadRequestError } from '@/shared/errors';
import { LIBRARY_FILES_DIR } from './library-files.storage';
export { LIBRARY_FILES_DIR, libraryFilePath } from './library-files.storage';

mkdirSync(LIBRARY_FILES_DIR, { recursive: true, mode: 0o700 });
chmodSync(LIBRARY_FILES_DIR, 0o700);

const upload = multer({
  defParamCharset: 'utf8',
  storage: multer.diskStorage({
    destination: LIBRARY_FILES_DIR,
    filename: (_req, _file, callback) => callback(null, `${crypto.randomUUID()}.zip`),
  }),
  fileFilter: (_req, file, callback) => {
    if (path.extname(file.originalname).toLowerCase() !== '.zip') {
      callback(new BadRequestError('Invalid file type. Allowed: ZIP'));
    } else {
      callback(null, true);
    }
  },
  // No fileSize limit: uncapped administrator uploads are a product choice.
  limits: { files: 1, fields: 3, parts: 5, fieldSize: 40_000, fieldNameSize: 64 },
}).single('file');

export const parseLibraryFileUpload: RequestHandler = (req, res, next) => {
  upload(req, res, error => {
    next(error instanceof multer.MulterError ? new BadRequestError(`Upload error: ${error.message}`) : error);
  });
};
