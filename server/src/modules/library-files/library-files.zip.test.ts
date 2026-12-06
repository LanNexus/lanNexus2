import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { ZipFile } from 'yazl';
import { readLibraryZipRootPng, validateLibraryZip } from './library-files.zip';

const directory = await mkdtemp('/tmp/opencode/library-zip-');
afterAll(() => rm(directory, { recursive: true, force: true }));

async function zipFile(empty: boolean) {
  const zip = new ZipFile();
  const filePath = path.join(directory, `${crypto.randomUUID()}.zip`);
  const writing = pipeline(zip.outputStream, createWriteStream(filePath));
  if (!empty) zip.addBuffer(Buffer.from('example'), 'example.txt');
  zip.end({ forceZip64Format: true, comment: '' });
  await writing;
  return filePath;
}

async function zipEntries(entries: { name: string; data: Buffer }[]) {
  const zip = new ZipFile();
  const filePath = path.join(directory, `${crypto.randomUUID()}.zip`);
  const writing = pipeline(zip.outputStream, createWriteStream(filePath));
  for (const entry of entries) zip.addBuffer(entry.data, entry.name);
  zip.end({ forceZip64Format: true, comment: '' });
  await writing;
  return filePath;
}

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe('library ZIP container sanity', () => {
  it('accepts populated and empty ZIP64 archives without extraction', async () => {
    await validateLibraryZip(await zipFile(false));
    await validateLibraryZip(await zipFile(true));
  });

  it('rejects false signatures and truncated ZIPs', async () => {
    for (const data of [Buffer.from('not a zip'), Buffer.from([0x50, 0x4b, 0x03, 0x04])]) {
      const filePath = path.join(directory, `${crypto.randomUUID()}.zip`);
      await Bun.write(filePath, data);
      await expect(validateLibraryZip(filePath)).rejects.toThrow('valid ZIP');
    }
  });

  it('honors cancellation before opening a file', async () => {
    const controller = new AbortController();
    controller.abort(new Error('Cancelled'));
    await expect(validateLibraryZip('not-opened', controller.signal)).rejects.toThrow('Cancelled');
  });
});

describe('library ZIP root PNG preview', () => {
  it('finds a PNG directly in the archive root', async () => {
    const filePath = await zipEntries([
      { name: 'readme.txt', data: Buffer.from('info') },
      { name: 'preview.PNG', data: png },
    ]);
    await expect(readLibraryZipRootPng(filePath, new AbortController().signal)).resolves.toEqual(png);
  });

  it('uses the only top-level folder as root', async () => {
    const filePath = await zipEntries([
      { name: 'package/icon.png', data: png },
      { name: 'package/data/readme.txt', data: Buffer.from('nested') },
    ]);
    await expect(readLibraryZipRootPng(filePath, new AbortController().signal)).resolves.toEqual(png);
  });

  it('does not search nested folders when the archive root has multiple entries', async () => {
    const filePath = await zipEntries([
      { name: 'package/icon.png', data: png },
      { name: 'readme.txt', data: Buffer.from('root file') },
    ]);
    await expect(readLibraryZipRootPng(filePath, new AbortController().signal)).resolves.toBeNull();
  });
});
