import { open } from 'node:fs/promises';
import yauzl from 'yauzl';
import { BadRequestError } from '@/shared/errors';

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
