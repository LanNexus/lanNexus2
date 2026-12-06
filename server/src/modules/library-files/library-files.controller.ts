import type { Request, Response } from 'express';
import { chmod, link, mkdtemp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import contentDisposition from 'content-disposition';
import { and, asc, desc, eq, exists, inArray, not, sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { gameLibraryFiles, games, libraryFiles, serverLibraryFiles, servers, type LibraryFile, type NewLibraryFile } from '@/db/schema';
import { commitIngestion, getIngestionSignal } from '@/middleware/ingestion';
import { gameVisibilityCondition } from '@/modules/games/games.access';
import { BadRequestError, NotFoundError, ValidationError } from '@/shared/errors';
import { like } from '@/shared/utils/like';
import { logger } from '@/shared/utils/logger';
import { buildMeta, parsePagination } from '@/shared/utils/pagination';
import { LibraryFileResource } from '@/modules/library-files/library-files.resource';
import { libraryFileVisibilityCondition } from '@/modules/library-files/library-files.access';
import { assertLibraryFolder } from '@/modules/library-files/library-folders.controller';
import { downloadRemoteLibraryZip } from '@/modules/library-files/library-files.remote';
import { LIBRARY_FILES_DIR, hashLibraryFile, libraryFilePath, retainLibraryFile, retireLibraryFile } from '@/modules/library-files/library-files.storage';
import { browseLibraryZip, readLibraryZipRootPng, validateLibraryZip } from '@/modules/library-files/library-files.zip';
import {
  createLibraryFileSchema, updateLibraryFileSchema, type BrowseLibraryZipQuery, type ImportLibraryFileInput, type ListLibraryFilesQuery,
} from '@/modules/library-files/library-files.validation';

function libraryEntry(item: LibraryFile) {
  return { ...LibraryFileResource.make(item), folderId: item.folderId, notForDistribution: item.notForDistribution };
}

function adminLibraryEntry(item: LibraryFile) {
  return { ...libraryEntry(item), sourceUrl: item.sourceUrl };
}

export async function listLibraryFiles(req: Request) {
  const query = req.query as unknown as ListLibraryFilesQuery;
  const { page, perPage, offset } = parsePagination(query);
  const conditions = [libraryFileVisibilityCondition(req)];
  if (query.search) conditions.push(like(libraryFiles.name, query.search));
  if (query.os) conditions.push(eq(libraryFiles.os, query.os));
  if (query.folderId !== undefined) conditions.push(eq(libraryFiles.folderId, query.folderId));
  if (query.gameId) {
    conditions.push(exists(db.select({ id: gameLibraryFiles.gameId }).from(gameLibraryFiles)
      .innerJoin(games, eq(gameLibraryFiles.gameId, games.id))
      .where(and(
        eq(gameLibraryFiles.libraryFileId, libraryFiles.id),
        eq(gameLibraryFiles.gameId, query.gameId),
        gameVisibilityCondition(req),
      ))));
  }
  if (query.serverId) {
    conditions.push(exists(db.select({ id: serverLibraryFiles.serverId }).from(serverLibraryFiles)
      .where(and(eq(serverLibraryFiles.libraryFileId, libraryFiles.id), eq(serverLibraryFiles.serverId, query.serverId)))));
  }
  const where = and(...conditions);
  const [items, counts] = await Promise.all([
    db.select().from(libraryFiles).where(where).orderBy(desc(libraryFiles.id)).limit(perPage).offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(libraryFiles).where(where),
  ]);
  const fileIds = items.map(item => item.id);
  const [gameLinks, serverLinks] = fileIds.length ? await Promise.all([
    db.select({ fileId: gameLibraryFiles.libraryFileId, target: { id: games.id, name: games.name, icon: games.icon } })
      .from(gameLibraryFiles)
      .innerJoin(games, eq(gameLibraryFiles.gameId, games.id))
      .where(and(inArray(gameLibraryFiles.libraryFileId, fileIds), gameVisibilityCondition(req)))
      .orderBy(asc(games.name), asc(games.id)),
    db.select({ fileId: serverLibraryFiles.libraryFileId, target: { id: servers.id, name: servers.name, icon: games.icon } })
      .from(serverLibraryFiles)
      .innerJoin(servers, eq(serverLibraryFiles.serverId, servers.id))
      .innerJoin(games, eq(servers.gameId, games.id))
      .where(inArray(serverLibraryFiles.libraryFileId, fileIds))
      .orderBy(asc(servers.name), asc(servers.id)),
  ]) : [[], []];
  const gamesByFile = Map.groupBy(gameLinks, link => link.fileId);
  const serversByFile = Map.groupBy(serverLinks, link => link.fileId);
  return {
    items: items.map(item => ({
      ...libraryEntry(item),
      usage: {
        games: gamesByFile.get(item.id)?.map(link => link.target) ?? [],
        servers: serversByFile.get(item.id)?.map(link => link.target) ?? [],
      },
    })),
    meta: buildMeta(Number(counts[0]?.total ?? 0), page, perPage),
  };
}

export async function listLibraryFileFilterOptions(req: Request) {
  const visibility = libraryFileVisibilityCondition(req);
  const [gameOptions, serverOptions] = await Promise.all([
    db.selectDistinct({ id: games.id, name: games.name }).from(gameLibraryFiles)
      .innerJoin(games, eq(gameLibraryFiles.gameId, games.id))
      .innerJoin(libraryFiles, eq(gameLibraryFiles.libraryFileId, libraryFiles.id))
      .where(and(gameVisibilityCondition(req), visibility))
      .orderBy(asc(games.name), asc(games.id)),
    db.selectDistinct({ id: servers.id, name: servers.name }).from(serverLibraryFiles)
      .innerJoin(servers, eq(serverLibraryFiles.serverId, servers.id))
      .innerJoin(libraryFiles, eq(serverLibraryFiles.libraryFileId, libraryFiles.id))
      .where(visibility)
      .orderBy(asc(servers.name), asc(servers.id)),
  ]);
  return { games: gameOptions, servers: serverOptions };
}

export async function getLibraryFile(req: Request, res: Response) {
  const item = db.select().from(libraryFiles).where(eq(libraryFiles.id, Number(req.params.id))).get();
  if (!item) throw new NotFoundError('Library file not found');
  res.setHeader('Cache-Control', 'no-store');
  return adminLibraryEntry(item);
}

export async function getLibraryFileContents(req: Request, res: Response) {
  const item = db.select().from(libraryFiles).where(and(
    eq(libraryFiles.id, Number(req.params.id)), libraryFileVisibilityCondition(req),
  )).get();
  if (!item) throw new NotFoundError('Library file not found');
  const file = libraryEntry(item);
  const filePath = libraryFilePath(item.storedFilename);
  if (!filePath) return { file, contents: null, message: 'Could not read the ZIP directory.' };
  const query = req.query as unknown as BrowseLibraryZipQuery;
  const { page, perPage, offset } = parsePagination(query);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  const release = retainLibraryFile(filePath);
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    const result = await browseLibraryZip(filePath, query.path, signal);
    return {
      file,
      contents: {
        path: query.path,
        items: result.entries.slice(offset, offset + perPage),
        skipped: result.skipped,
        meta: buildMeta(result.entries.length, page, perPage),
      },
    };
  } catch (error) {
    if (!(error instanceof BadRequestError)) throw error;
    return { file, contents: null, message: error.message };
  } finally {
    res.off('close', cancel);
    await release();
  }
}

export async function getLibraryFileIcon(req: Request, res: Response) {
  const item = db.select().from(libraryFiles).where(and(
    eq(libraryFiles.id, Number(req.params.id)), libraryFileVisibilityCondition(req),
  )).get();
  if (!item) throw new NotFoundError('Library file not found');
  const filePath = libraryFilePath(item.storedFilename);
  if (!filePath) throw new NotFoundError('Library file not found');

  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  const release = retainLibraryFile(filePath);
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    let icon: Buffer | null;
    try {
      icon = await readLibraryZipRootPng(filePath, signal);
    } catch (error) {
      if (!(error instanceof BadRequestError)) throw error;
      icon = null;
    }
    if (!icon) {
      res.status(404).end();
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type('image/png').send(icon);
  } finally {
    res.off('close', cancel);
    await release();
  }
}

export async function createLibraryFile(req: Request) {
  // Validation belongs inside ingestion so any rejected metadata removes the upload.
  const parsed = createLibraryFileSchema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError('Request validation failed', parsed.error.flatten().fieldErrors);
  if (!req.file) throw new BadRequestError('A ZIP file is required');
  const upload = await prepareUpload(req, req.file);
  const item = insertLibraryFile({ ...parsed.data, ...upload });
  commitIngestion(req);
  return adminLibraryEntry(item);
}

function insertLibraryFile(input: NewLibraryFile) {
  return db.transaction(tx => {
    assertLibraryFolder(tx, input.folderId);
    return tx.insert(libraryFiles).values(input).returning().get()!;
  }, { behavior: 'immediate' });
}

export async function importLibraryFile(req: Request) {
  const input = req.body as ImportLibraryFileInput;
  const signal = getIngestionSignal(req)!;
  if (input.folderId != null) db.transaction(tx => assertLibraryFolder(tx, input.folderId));
  const staging = await mkdtemp(path.join(LIBRARY_FILES_DIR, '.import-'));
  const downloadedPath = path.join(staging, 'download.zip');
  const storedFilename = `${crypto.randomUUID()}.zip`;
  const storedPath = path.join(LIBRARY_FILES_DIR, storedFilename);
  let linked = false;
  let committed = false;
  try {
    const originalFilename = await downloadRemoteLibraryZip(input.sourceUrl, downloadedPath, signal);
    await validateLibraryZip(downloadedPath, signal);
    const { size } = await stat(downloadedPath);
    const sha1 = await hashLibraryFile(downloadedPath, signal);
    await link(downloadedPath, storedPath);
    linked = true;
    signal.throwIfAborted();
    const item = insertLibraryFile({
      ...input,
      name: input.name ?? originalFilename.slice(0, -4),
      description: input.description ?? 'Imported from URL',
      originalFilename,
      storedFilename,
      size,
      sha1,
    });
    committed = true;
    commitIngestion(req);
    return adminLibraryEntry(item);
  } finally {
    if (linked && !committed) await retireLibraryFile(storedPath);
    await rm(staging, { recursive: true, force: true }).catch(error => {
      logger.warn('Could not remove staged library import', { error: String(error) });
    });
  }
}

async function prepareUpload(req: Request, file: Express.Multer.File) {
  const signal = getIngestionSignal(req);
  await chmod(file.path, 0o600);
  await validateLibraryZip(file.path, signal);
  const sha1 = await hashLibraryFile(file.path, signal);
  return { storedFilename: file.filename, originalFilename: file.originalname, size: file.size, sha1 };
}

export async function updateLibraryFile(req: Request, res: Response) {
  const parsed = updateLibraryFileSchema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError('Request validation failed', parsed.error.flatten().fieldErrors);
  if (!req.file && !Object.keys(parsed.data).length) throw new BadRequestError('Provide file details or a replacement ZIP');
  const replacement = req.file ? await prepareUpload(req, req.file) : undefined;
  getIngestionSignal(req)?.throwIfAborted();
  const id = eq(libraryFiles.id, Number(req.params.id));
  const { updated, oldPath } = db.transaction(tx => {
    const existing = tx.select().from(libraryFiles).where(id).get();
    if (!existing) throw new NotFoundError('Library file not found');
    assertLibraryFolder(tx, parsed.data.folderId);
    const updated = tx.update(libraryFiles).set({
      ...parsed.data,
      ...(replacement ? { ...replacement, sourceUrl: null } : {}),
    }).where(id).returning().get()!;
    return { updated, oldPath: replacement ? libraryFilePath(existing.storedFilename) : null };
  }, { behavior: 'immediate' });
  commitIngestion(req);
  if (oldPath) await retireLibraryFile(oldPath);
  res.status(200);
  return adminLibraryEntry(updated);
}

export async function deleteLibraryFile(req: Request) {
  const item = db.delete(libraryFiles).where(eq(libraryFiles.id, Number(req.params.id)))
    .returning({ storedFilename: libraryFiles.storedFilename }).get();
  // Foreign keys remove attachment links with the row. Existing readers keep
  // their snapshot until they finish.
  const filePath = item && libraryFilePath(item.storedFilename);
  if (filePath) await retireLibraryFile(filePath);
}

function unlinkedLibraryFilesCondition() {
  return and(
    not(exists(db.select({ id: gameLibraryFiles.libraryFileId }).from(gameLibraryFiles)
      .where(eq(gameLibraryFiles.libraryFileId, libraryFiles.id)))),
    not(exists(db.select({ id: serverLibraryFiles.libraryFileId }).from(serverLibraryFiles)
      .where(eq(serverLibraryFiles.libraryFileId, libraryFiles.id)))),
  );
}

export async function countUnlinkedLibraryFiles() {
  const count = db.select({ count: sql<number>`count(*)` }).from(libraryFiles)
    .where(unlinkedLibraryFilesCondition()).get()?.count ?? 0;
  return { count: Number(count) };
}

export async function deleteUnlinkedLibraryFiles(_req: Request, res: Response) {
  const removed = db.delete(libraryFiles).where(unlinkedLibraryFilesCondition())
    .returning({ storedFilename: libraryFiles.storedFilename }).all();
  await Promise.all(removed.map(({ storedFilename }) => {
    const filePath = libraryFilePath(storedFilename);
    return filePath ? retireLibraryFile(filePath) : Promise.resolve();
  }));
  res.status(200);
  return { deleted: removed.length };
}

export async function downloadLibraryFile(req: Request, res: Response) {
  const item = db.select().from(libraryFiles).where(eq(libraryFiles.id, Number(req.params.id))).get();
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
  res.setHeader('ETag', `"${Bun.SHA256.hash(item.storedFilename, 'hex')}"`);
  // sendFile preserves HEAD and byte-range support without replacing the header.
  const release = retainLibraryFile(filePath);
  try {
    await new Promise<void>((resolve, reject) => {
      res.sendFile(filePath, { lastModified: false }, error => {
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
  } finally {
    await release();
  }
}
