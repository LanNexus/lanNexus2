import type { Request, Response } from 'express';
import { chmod } from 'node:fs/promises';
import contentDisposition from 'content-disposition';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { libraryFiles } from '@/db/schema';
import { commitIngestion, getIngestionSignal } from '@/middleware/ingestion';
import { BadRequestError, NotFoundError, ValidationError } from '@/shared/errors';
import { like } from '@/shared/utils/like';
import { buildMeta, parsePagination } from '@/shared/utils/pagination';
import { LibraryFileResource } from '@/modules/library-files/library-files.resource';
import { libraryFilePath } from '@/modules/library-files/library-files.upload';
import { validateLibraryZip } from '@/modules/library-files/library-files.zip';
import { createLibraryFileSchema, type ListLibraryFilesQuery } from '@/modules/library-files/library-files.validation';

export async function listLibraryFiles(req: Request) {
  const query = req.query as unknown as ListLibraryFilesQuery;
  const { page, perPage, offset } = parsePagination(query);
  const conditions = [];
  if (query.search) conditions.push(like(libraryFiles.name, query.search));
  if (query.os) conditions.push(eq(libraryFiles.os, query.os));
  const where = and(...conditions);
  const [items, counts] = await Promise.all([
    db.select().from(libraryFiles).where(where).orderBy(desc(libraryFiles.id)).limit(perPage).offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(libraryFiles).where(where),
  ]);
  return { items: LibraryFileResource.collection(items), meta: buildMeta(Number(counts[0]?.total ?? 0), page, perPage) };
}

export async function createLibraryFile(req: Request) {
  // Validation belongs inside ingestion so any rejected metadata removes the upload.
  const parsed = createLibraryFileSchema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError('Request validation failed', parsed.error.flatten().fieldErrors);
  if (!req.file) throw new BadRequestError('A ZIP file is required');
  const signal = getIngestionSignal(req);
  await chmod(req.file.path, 0o600);
  await validateLibraryZip(req.file.path, signal);
  signal?.throwIfAborted();
  const [item] = await db.insert(libraryFiles).values({
    ...parsed.data,
    storedFilename: req.file.filename,
    originalFilename: req.file.originalname,
    size: req.file.size,
  }).returning();
  commitIngestion(req);
  return LibraryFileResource.make(item!);
}

export async function downloadLibraryFile(req: Request, res: Response) {
  const [item] = await db.select().from(libraryFiles).where(eq(libraryFiles.id, Number(req.params.id))).limit(1);
  if (!item) throw new NotFoundError('Library file not found');
  const filePath = libraryFilePath(item.storedFilename);
  if (!filePath) throw new NotFoundError('Library file not found');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type('application/zip');
  // Keep the header ASCII-only: Bun can drop raw Latin-1 filename fallbacks.
  // The library escapes the fallback and encodes the original as filename*.
  res.setHeader('Content-Disposition', contentDisposition(item.originalFilename, {
    fallback: item.originalFilename.replace(/[^\x20-\x7e]/g, '_'),
  }));
  // sendFile preserves HEAD and byte-range support without replacing the header.
  await new Promise<void>((resolve, reject) => {
    res.sendFile(filePath, error => {
      if (!error) { resolve(); return; }
      if ('status' in error && error.status === 416 && !res.headersSent) {
        res.status(416).end();
        resolve();
        return;
      }
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') reject(new NotFoundError('Library file not found'));
      else reject(error);
    });
  });
}
