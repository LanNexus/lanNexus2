import { lstat, open } from 'node:fs/promises';
import { and, asc, eq, gt, isNull, or } from 'drizzle-orm';
import { db } from '@/db/client';
import { libraryFiles, type LibraryFile } from '@/db/schema';
import { ConflictError } from '@/shared/errors';
import type { LibraryFilesBundle, ValidatedLibraryFile } from '@/modules/library-files/library-files.bundle';
import { libraryFilePath, retainLibraryFile } from '@/modules/library-files/library-files.storage';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type LibraryFileSelections = Map<string, LibraryFile | string>;
class ChangedLibraryCandidates extends Error {}

async function identicalFiles(incoming: string, candidate: string, size: number, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  const source = await open(incoming, 'r');
  try {
    const target = await open(candidate, 'r').catch(() => null);
    if (!target) return false;
    try {
      const sourceBytes = Buffer.alloc(64 * 1024);
      const targetBytes = Buffer.alloc(64 * 1024);
      let offset = 0;
      while (offset < size) {
        signal.throwIfAborted();
        const length = Math.min(sourceBytes.length, size - offset);
        const sourceRead = await source.read(sourceBytes, 0, length, offset);
        const targetRead = await target.read(targetBytes, 0, length, offset).catch(() => null);
        if (sourceRead.bytesRead !== length || targetRead?.bytesRead !== length ||
            !sourceBytes.subarray(0, length).equals(targetBytes.subarray(0, length))) return false;
        offset += length;
      }
      const stat = await target.stat().catch(() => null);
      return stat?.isFile() === true && stat.size === size;
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}

export async function withResolvedLibraryFiles<Result>(
  bundle: LibraryFilesBundle | undefined,
  files: ValidatedLibraryFile[],
  signal: AbortSignal,
  commit: (tx: Transaction, selections: LibraryFileSelections) => Result,
  beforeCommit?: () => Promise<void>,
): Promise<{ value: Result; discarded: string[] }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const releases: Array<() => Promise<void>> = [];
    try {
      const selections: LibraryFileSelections = new Map();
      const snapshots = new Map<string, { rows: LibraryFile[]; condition: ReturnType<typeof and> }>();
      const canonical = new Map<string, Array<{ entry: string; file: ValidatedLibraryFile }>>();
      for (const item of bundle?.items ?? []) {
        signal.throwIfAborted();
        const file = files.find(file => file.name === item.path)!;
        const key = JSON.stringify([item.os, file.size, file.sha1]);
        let snapshot = snapshots.get(key);
        if (!snapshot) {
          const condition = and(eq(libraryFiles.os, item.os), eq(libraryFiles.size, file.size),
            eq(libraryFiles.notForDistribution, false), or(eq(libraryFiles.sha1, file.sha1), isNull(libraryFiles.sha1)));
          const rows: LibraryFile[] = [];
          let lastId = 0;
          while (true) {
            signal.throwIfAborted();
            const page = db.select().from(libraryFiles).where(and(condition, gt(libraryFiles.id, lastId)))
              .orderBy(asc(libraryFiles.id)).limit(100).all();
            rows.push(...page);
            if (page.length < 100) break;
            lastId = page[page.length - 1]!.id;
          }
          snapshot = { rows, condition };
          snapshots.set(key, snapshot);
        }
        let match: LibraryFile | undefined;
        for (const candidate of snapshot.rows) {
          signal.throwIfAborted();
          const candidatePath = libraryFilePath(candidate.storedFilename);
          if (!candidatePath) continue;
          const release = retainLibraryFile(candidatePath);
          let keep = false;
          try {
            const stat = await lstat(candidatePath).catch(() => null);
            if (stat?.isFile() && stat.size === file.size &&
                await identicalFiles(file.destination, candidatePath, file.size, signal)) {
              match = candidate;
              keep = true;
              releases.push(release);
              break;
            }
          } finally {
            if (!keep) await release();
          }
        }
        if (match) {
          selections.set(item.path, match);
          continue;
        }
        const prior = canonical.get(key) ?? [];
        let shared: string | undefined;
        for (const candidate of prior) {
          if (await identicalFiles(file.destination, candidate.file.destination, file.size, signal)) {
            shared = candidate.entry;
            break;
          }
        }
        selections.set(item.path, shared ?? item.path);
        if (!shared) {
          prior.push({ entry: item.path, file });
          canonical.set(key, prior);
        }
      }
      signal.throwIfAborted();
      await beforeCommit?.();
      signal.throwIfAborted();
      const value = db.transaction(tx => {
        for (const snapshot of snapshots.values()) {
          const current = tx.select().from(libraryFiles).where(snapshot.condition).orderBy(asc(libraryFiles.id)).all();
          if (JSON.stringify(current) !== JSON.stringify(snapshot.rows)) throw new ChangedLibraryCandidates();
        }
        return commit(tx, selections);
      }, { behavior: 'immediate' });
      const retained = new Set([...selections.values()].filter((value): value is string => typeof value === 'string'));
      return { value, discarded: files.filter(file => !retained.has(file.name)).map(file => file.destination) };
    } catch (error) {
      if (!(error instanceof ChangedLibraryCandidates)) throw error;
    } finally {
      await Promise.all(releases.map(release => release()));
    }
  }
  throw new ConflictError('Library files changed during import; retry the import');
}