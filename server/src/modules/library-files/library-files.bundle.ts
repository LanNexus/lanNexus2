import path from 'node:path';
import { chmod, lstat, mkdir } from 'node:fs/promises';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { libraryFiles, gameLibraryFiles, serverLibraryFiles } from '@/db/schema';
import { BadRequestError } from '@/shared/errors';
import type { ZipPlan } from '@/shared/utils/zip-export';
import type { ZipSource } from '@/shared/utils/zip-reader';
import { LIBRARY_FILES_DIR, hashLibraryFile, libraryFilePath, retainLibraryFile } from './library-files.storage';
import { validateLibraryZip } from './library-files.zip';
import type { LibraryFileSelections } from '@/modules/library-files/library-files.import';

const bundlePath = /^library-files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.zip$(?![\s\S])/;
const nonblank = (max: number) => z.string().min(1).max(max).refine(value => value.trim().length > 0);
export const libraryFileBundleItemSchema = z.object({
  path: z.string().regex(bundlePath),
  name: nonblank(255),
  description: nonblank(10_000),
  os: z.enum(['windows', 'linux', 'macos', 'any']),
  originalFilename: z.string().min(1).max(255).refine(value => !/[\/\\\x00-\x1f\x7f-\x9f]/.test(value) && /\.zip$/i.test(value)),
  size: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();
export const libraryFilesBundleSchema = z.unknown().superRefine((raw, ctx) => {
  if (raw && typeof raw === 'object' && 'items' in raw && Array.isArray(raw.items) && raw.items.length > 256) {
    ctx.addIssue({ code: 'custom', message: 'Too many library files', fatal: true });
  }
}).pipe(z.object({
  version: z.literal(1),
  items: z.array(libraryFileBundleItemSchema).max(256),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.items.map(item => item.path)).size !== value.items.length) ctx.addIssue({ code: 'custom', message: 'Duplicate library file path' });
}));
export type LibraryFilesBundle = z.infer<typeof libraryFilesBundleSchema>;
export interface PreparedLibraryFiles { manifest: LibraryFilesBundle; entries: ZipPlan['entries']; sourceEntries: { sourceId: number; entry: string }[] }
export const emptyLibraryFilesBundle = (): PreparedLibraryFiles => ({ manifest: { version: 1, items: [] }, entries: [], sourceEntries: [] });

/** Snapshot links and metadata, then verify every source before creating ZIP bytes. */
export async function prepareLibraryFiles(kind: 'game' | 'server', id: string | number): Promise<PreparedLibraryFiles & { release(): Promise<void> }> {
  const { db } = await import('@/db/client');
  const rows = kind === 'game'
    ? db.select({ file: libraryFiles }).from(gameLibraryFiles).innerJoin(libraryFiles, eq(libraryFiles.id, gameLibraryFiles.libraryFileId)).where(eq(gameLibraryFiles.gameId, String(id))).limit(257).all()
    : db.select({ file: libraryFiles }).from(serverLibraryFiles).innerJoin(libraryFiles, eq(libraryFiles.id, serverLibraryFiles.libraryFileId)).where(eq(serverLibraryFiles.serverId, Number(id))).limit(257).all();
  if (rows.length > 256) throw new BadRequestError('Export contains too many library files');
  const releases: (() => Promise<void>)[] = [];
  const result = {
    ...emptyLibraryFilesBundle(),
    async release() { await Promise.all(releases.splice(0).map(release => release())); },
  };
  try {
    const sources = rows.map(({ file }) => {
      const source = libraryFilePath(file.storedFilename);
      if (!source) throw new BadRequestError('Invalid library file source');
      releases.push(retainLibraryFile(source));
      return { file, source };
    });
    for (const { file, source } of sources) {
      const stat = await lstat(source).catch(() => null);
      if (!stat?.isFile() || stat.size !== file.size) throw new BadRequestError('Library file source is missing, nonregular, or has changed size');
      const item = libraryFileBundleItemSchema.parse({ path: `library-files/${crypto.randomUUID()}.zip`, name: file.name, description: file.description, os: file.os, originalFilename: file.originalFilename, size: file.size });
      result.manifest.items.push(item);
      result.entries.push({ name: item.path, path: source, expectedSize: file.size });
      result.sourceEntries.push({ sourceId: file.id, entry: item.path });
    }
    libraryFilesBundleSchema.parse(result.manifest);
    return result;
  } catch (error) {
    await result.release();
    throw error;
  }
}

export interface ExtractedLibraryFile { name: string; destination: string; storedFilename: string; size: number }
/** Called during the single outer traversal; claim ownership only after exclusive creation. */
export async function extractLibraryFile(source: ZipSource, owned: string[]): Promise<ExtractedLibraryFile | undefined> {
  const name = source.entry.fileName;
  if (name === 'library-files') throw new BadRequestError('Invalid library file entry');
  if (!name.startsWith('library-files/')) return;
  if (name.endsWith('/')) {
    if (name !== 'library-files/' || source.entry.uncompressedSize !== 0) throw new BadRequestError('Invalid library file directory');
    await source.readSmall(0);
    return;
  }
  if (!bundlePath.test(name) || ((source.entry.externalFileAttributes >>> 16) & 0xf000) === 0x4000) throw new BadRequestError('Invalid library file entry');
  const storedFilename = `${crypto.randomUUID()}.zip`;
  const destination = path.join(LIBRARY_FILES_DIR, storedFilename);
  await mkdir(LIBRARY_FILES_DIR, { recursive: true, mode: 0o700 });
  await chmod(LIBRARY_FILES_DIR, 0o700);
  const { size } = await source.extract(destination, undefined, () => owned.push(destination));
  return { name, destination, storedFilename, size };
}

export type ValidatedLibraryFile = ExtractedLibraryFile & { sha1: string };

export async function validateExtractedLibraryFiles(bundle: LibraryFilesBundle | undefined, files: ExtractedLibraryFile[], signal?: AbortSignal): Promise<ValidatedLibraryFile[]> {
  const items = bundle?.items ?? [];
  if (files.length !== items.length) throw new BadRequestError('Library file entries do not match the manifest');
  const validated: ValidatedLibraryFile[] = [];
  for (const item of items) {
    const [file, duplicate] = files.filter(file => file.name === item.path);
    if (!file || duplicate || file.size !== item.size) throw new BadRequestError('Library file entry is missing or has an incorrect size');
    await validateLibraryZip(file.destination, signal);
    validated.push({ ...file, sha1: await hashLibraryFile(file.destination, signal) });
  }
  return validated;
}

/** Only attachment descriptors must agree: repository edits may change ordinary metadata. */
export function assertLibraryFilesMatch(embedded: LibraryFilesBundle | undefined, endpoint: LibraryFilesBundle | undefined): void {
  const canonical = (bundle: LibraryFilesBundle | undefined) => JSON.stringify((bundle?.items ?? []).map(item => [item.path, item.name, item.description, item.os, item.originalFilename, item.size]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  if (canonical(embedded) !== canonical(endpoint)) throw new BadRequestError('Repository attachment manifests do not match');
}

type Transaction = Parameters<Parameters<typeof import('@/db/client').db.transaction>[0]>[0];
export function insertLibraryFiles(tx: Transaction, kind: 'game' | 'server', id: string | number, bundle: LibraryFilesBundle | undefined, files: ValidatedLibraryFile[], selections: LibraryFileSelections): Map<string, number> {
  const createdIds = new Map<string, number>();
  for (const item of bundle?.items ?? []) {
    const file = files.find(file => file.name === item.path)!;
    const selection = selections.get(item.path)!;
    let libraryFileId: number;
    if (typeof selection !== 'string') {
      libraryFileId = selection.id;
      if (selection.sha1 === null) tx.update(libraryFiles).set({ sha1: file.sha1 }).where(eq(libraryFiles.id, selection.id)).run();
    } else if (selection !== item.path) {
      libraryFileId = createdIds.get(selection)!;
    } else {
      const [created] = tx.insert(libraryFiles).values({ name: item.name, description: item.description, os: item.os, originalFilename: item.originalFilename, storedFilename: file.storedFilename, size: file.size, sha1: file.sha1 }).returning({ id: libraryFiles.id }).all();
      libraryFileId = created!.id;
    }
    if (kind === 'game') tx.insert(gameLibraryFiles).values({ gameId: String(id), libraryFileId }).onConflictDoNothing().run();
    else tx.insert(serverLibraryFiles).values({ serverId: Number(id), libraryFileId }).onConflictDoNothing().run();
    createdIds.set(item.path, libraryFileId);
  }
  return createdIds;
}
