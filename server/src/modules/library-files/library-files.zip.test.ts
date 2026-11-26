import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { ZipFile } from 'yazl';
import { validateLibraryZip } from './library-files.zip';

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
