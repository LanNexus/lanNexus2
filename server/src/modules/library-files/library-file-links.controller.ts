import type { Request, Response } from 'express';
import { and, asc, eq, type SQL } from 'drizzle-orm';
import { db } from '@/db/client';
import { gameLibraryFiles, games, libraryFiles, serverLibraryFiles, servers } from '@/db/schema';
import { assertGameVisible } from '@/modules/games/games.access';
import { libraryFileVisibilityCondition } from '@/modules/library-files/library-files.access';
import { LibraryFileResource } from '@/modules/library-files/library-files.resource';
import type {
  GameLibraryFilesParams,
  GameLibraryFileLinkParams,
  ServerLibraryFilesParams,
  ServerLibraryFileLinkParams,
} from '@/modules/library-files/library-file-links.validation';
import { NotFoundError } from '@/shared/errors';
import { ROLES } from '@/shared/permissions';

async function requireGame(id: string) {
  const [game] = await db.select({ status: games.status }).from(games).where(eq(games.id, id)).limit(1);
  if (!game) throw new NotFoundError('Game not found');
  return game;
}

async function requireServer(id: number) {
  const [server] = await db.select({ id: servers.id }).from(servers).where(eq(servers.id, id)).limit(1);
  if (!server) throw new NotFoundError('Server not found');
}

async function requireFile(id: number) {
  const [file] = await db.select().from(libraryFiles).where(eq(libraryFiles.id, id)).limit(1);
  if (!file) throw new NotFoundError('Library file not found');
  return file;
}

export async function listGameLibraryFiles(req: Request) {
  const { id } = req.params as unknown as GameLibraryFilesParams;
  const game = await requireGame(id);
  assertGameVisible(req, game);
  const rows = await db.select({ file: libraryFiles }).from(gameLibraryFiles)
    .innerJoin(libraryFiles, eq(gameLibraryFiles.libraryFileId, libraryFiles.id))
    .where(and(eq(gameLibraryFiles.gameId, id), libraryFileVisibilityCondition(req)))
    .orderBy(asc(libraryFiles.name), asc(libraryFiles.id));
  return { items: LibraryFileResource.collection(rows.map(row => row.file)) };
}

export async function attachGameLibraryFile(req: Request) {
  const { id, fileId } = req.params as unknown as GameLibraryFileLinkParams;
  await requireGame(id);
  const file = await requireFile(fileId);
  await db.insert(gameLibraryFiles).values({ gameId: id, libraryFileId: fileId }).onConflictDoNothing();
  return LibraryFileResource.make(file);
}

export async function detachGameLibraryFile(req: Request, res: Response) {
  const { id, fileId } = req.params as unknown as GameLibraryFileLinkParams;
  await requireGame(id);
  await db.delete(gameLibraryFiles).where(and(eq(gameLibraryFiles.gameId, id), eq(gameLibraryFiles.libraryFileId, fileId)));
  res.status(204);
}

export async function listServerLibraryFiles(req: Request) {
  const { id } = req.params as unknown as ServerLibraryFilesParams;
  await requireServer(id);
  if (req.user?.role === ROLES.MODERATOR) {
    // Moderators can inspect what the server uses without exposing download links.
    return { items: getServerLibraryFiles(id).map(file => ({
      id: file.id,
      name: file.name,
      description: file.description,
      os: file.os,
      originalFilename: file.originalFilename,
      size: file.size,
      notForDistribution: file.notForDistribution,
    })) };
  }
  return { items: LibraryFileResource.collection(getServerLibraryFiles(id, libraryFileVisibilityCondition(req))) };
}

export function getServerLibraryFiles(id: number, visibility?: SQL) {
  return db.select({ file: libraryFiles }).from(serverLibraryFiles)
    .innerJoin(libraryFiles, eq(serverLibraryFiles.libraryFileId, libraryFiles.id))
    .where(and(eq(serverLibraryFiles.serverId, id), visibility))
    .orderBy(asc(libraryFiles.name), asc(libraryFiles.id))
    .all().map(row => row.file);
}

export async function attachServerLibraryFile(req: Request) {
  const { id, fileId } = req.params as unknown as ServerLibraryFileLinkParams;
  await requireServer(id);
  const file = await requireFile(fileId);
  await db.insert(serverLibraryFiles).values({ serverId: id, libraryFileId: fileId }).onConflictDoNothing();
  return LibraryFileResource.make(file);
}

export async function detachServerLibraryFile(req: Request, res: Response) {
  const { id, fileId } = req.params as unknown as ServerLibraryFileLinkParams;
  await requireServer(id);
  await db.delete(serverLibraryFiles).where(and(eq(serverLibraryFiles.serverId, id), eq(serverLibraryFiles.libraryFileId, fileId)));
  res.status(204);
}
