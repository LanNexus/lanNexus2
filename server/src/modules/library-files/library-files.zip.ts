import { open } from 'node:fs/promises';
import yauzl from 'yauzl';
import { BadRequestError, ServiceUnavailableError } from '@/shared/errors';

const maxBrowseEntries = 50_000;
const maxDirectoryBytes = 32 * 1024 * 1024;
const maxBrowsePathLength = 1024;
let activeBrowses = 0;

export function isBrowsableZipPath(value: string) {
  return value.length <= maxBrowsePathLength && !/[\x00-\x1f\x7f\\]/.test(value) &&
    yauzl.validateFileName(value) === null &&
    value.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

type ArchiveChild = { name: string; kind: 'folder' } | { name: string; kind: 'file'; size: number };

export async function browseLibraryZip(filePath: string, folder: string, signal: AbortSignal) {
  if (activeBrowses >= 4) throw new ServiceUnavailableError('ZIP browsing is busy. Try again shortly.');
  activeBrowses++;
  let zip: Awaited<ReturnType<typeof yauzl.openPromise>> | undefined;
  const children = new Map<string, ArchiveChild>();
  const prefix = folder ? `${folder}/` : '';
  let foundFolder = !folder;
  let directoryBytes = 0;
  let skipped = 0;
  try {
    signal.throwIfAborted();
    zip = await yauzl.openPromise(filePath, { lazyEntries: true, autoClose: false, decodeStrings: false });
    if (zip.entryCount > maxBrowseEntries) throw new BadRequestError('This ZIP has too many entries to browse.');

    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      directoryBytes += 46 + entry.fileNameLength + entry.extraFieldLength + entry.fileCommentLength;
      if (directoryBytes > maxDirectoryBytes) throw new BadRequestError('This ZIP directory is too large to browse.');
      const rawName = yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, false);
      const isFolder = rawName.endsWith('/') || (entry.externalFileAttributes & 0x10) !== 0 ||
        ((entry.externalFileAttributes >>> 16) & 0xf000) === 0x4000;
      const pathname = rawName.replace(/\/$/, '');
      if (!isBrowsableZipPath(pathname)) {
        skipped++;
        continue;
      }
      if (pathname === folder && isFolder) foundFolder = true;
      if (!pathname.startsWith(prefix)) continue;
      foundFolder = true;
      const relative = pathname.slice(prefix.length);
      const separator = relative.indexOf('/');
      const name = separator < 0 ? relative : relative.slice(0, separator);
      const child: ArchiveChild = separator >= 0 || isFolder
        ? { name, kind: 'folder' }
        : { name, kind: 'file', size: entry.uncompressedSize };
      const key = `${child.kind}:${name}`;
      if (!children.has(key)) children.set(key, child);
    }
  } catch (error) {
    if (error instanceof BadRequestError) throw error;
    if (signal.aborted) throw new BadRequestError('ZIP browsing was interrupted. Try again.');
    throw new BadRequestError('Could not read the ZIP directory.');
  } finally {
    try {
      const openedZip = zip;
      if (openedZip?.isOpen) {
        // A failed read already emitted its error; closing only releases the handle.
        if (openedZip.emittedError) openedZip.close();
        else await new Promise<void>(resolve => {
          openedZip.once('error', resolve);
          openedZip.once('close', resolve);
          openedZip.close();
        });
      }
    }
    finally { activeBrowses--; }
  }

  if (!foundFolder) throw new BadRequestError('This folder is not in the ZIP.');
  const entries = [...children.values()].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  });
  return { entries, skipped };
}

/** Bounded signature and ZIP-directory sanity only; never extract or inflate entries. */
export async function validateLibraryZip(filePath: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const file = await open(filePath, 'r');
  try {
    const signature = Buffer.alloc(4);
    const { bytesRead } = await file.read(signature, 0, 4, 0);
    if (bytesRead !== 4 || ![0x04034b50, 0x06054b50, 0x06064b50, 0x08074b50].includes(signature.readUInt32LE())) {
      throw new BadRequestError('File is not a valid ZIP archive');
    }
  } finally {
    await file.close();
  }
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (error, zip) => {
      if (error || !zip) {
        reject(new BadRequestError('File is not a valid ZIP archive'));
        return;
      }
      zip.once('error', () => reject(new BadRequestError('File is not a valid ZIP archive')));
      zip.once('close', resolve);
      zip.close();
    });
  });
  signal?.throwIfAborted();
}
