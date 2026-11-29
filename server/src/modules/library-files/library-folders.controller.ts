import type { Request, Response } from 'express';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { db } from '@/db/client';
import { libraryFiles, libraryFolders } from '@/db/schema';
import { ConflictError, NotFoundError } from '@/shared/errors';
import type { CreateLibraryFolderInput, ImportLibraryFoldersInput } from '@/modules/library-files/library-files.validation';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function assertLibraryFolder(tx: Transaction, id: number | null | undefined) {
  if (id == null) return;
  if (!tx.select({ id: libraryFolders.id }).from(libraryFolders).where(eq(libraryFolders.id, id)).get()) {
    throw new NotFoundError('Library folder not found');
  }
}

function findSibling(tx: Transaction, name: string, parentId: number | null, exceptId?: number) {
  return tx.select().from(libraryFolders).where(and(
    parentId === null ? isNull(libraryFolders.parentId) : eq(libraryFolders.parentId, parentId),
    eq(sql`${libraryFolders.name} collate nocase`, name),
    exceptId === undefined ? undefined : ne(libraryFolders.id, exceptId),
  )).get();
}

export async function listLibraryFolders() {
  const items = db.select().from(libraryFolders).orderBy(asc(sql`${libraryFolders.name} collate nocase`), asc(libraryFolders.id)).all();
  return { items };
}

export async function createLibraryFolder(req: Request) {
  const input = req.body as CreateLibraryFolderInput;
  return db.transaction(tx => {
    assertLibraryFolder(tx, input.parentId);
    if (findSibling(tx, input.name, input.parentId)) throw new ConflictError('A folder with that name already exists here');
    return tx.insert(libraryFolders).values(input).returning().get()!;
  }, { behavior: 'immediate' });
}

export async function renameLibraryFolder(req: Request) {
  const id = Number(req.params.id);
  const { name } = req.body as { name: string };
  return db.transaction(tx => {
    const folder = tx.select().from(libraryFolders).where(eq(libraryFolders.id, id)).get();
    if (!folder) throw new NotFoundError('Library folder not found');
    if (findSibling(tx, name, folder.parentId, id)) throw new ConflictError('A folder with that name already exists here');
    return tx.update(libraryFolders).set({ name }).where(eq(libraryFolders.id, id)).returning().get()!;
  }, { behavior: 'immediate' });
}

export async function deleteLibraryFolder(req: Request) {
  const id = Number(req.params.id);
  db.transaction(tx => {
    if (tx.select({ id: libraryFolders.id }).from(libraryFolders).where(eq(libraryFolders.parentId, id)).get()) {
      throw new ConflictError('Remove this folder’s subfolders before deleting it');
    }
    const deleted = tx.delete(libraryFolders).where(eq(libraryFolders.id, id)).returning({ id: libraryFolders.id }).get();
    if (!deleted) throw new NotFoundError('Library folder not found');
  }, { behavior: 'immediate' });
}

export async function importLibraryFolders(req: Request, res: Response) {
  const { folders } = req.body as ImportLibraryFoldersInput;
  db.transaction(tx => {
    for (const { name, fileIds } of folders) {
      const folder = findSibling(tx, name, null) ?? tx.insert(libraryFolders).values({ name }).returning().get()!;
      const batchSize = 500;
      for (let start = 0; start < fileIds.length; start += batchSize) {
        // An older browser layout must not override organization already shared on the server.
        tx.update(libraryFiles).set({ folderId: folder.id }).where(and(
          isNull(libraryFiles.folderId),
          inArray(libraryFiles.id, fileIds.slice(start, start + batchSize)),
        )).run();
      }
    }
  }, { behavior: 'immediate' });
  res.status(204);
}
