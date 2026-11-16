import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

export interface FileHash {
  sha256: string;
  size: number;
}

/**
 * Stream a file through SHA-256 so memory stays flat regardless of file size.
 */
export async function hashFile(filePath: string, signal?: AbortSignal): Promise<FileHash> {
  signal?.throwIfAborted();
  const hash = createHash('sha256');
  try {
    await pipeline(createReadStream(filePath), async (source) => {
      for await (const chunk of source) {
        signal?.throwIfAborted();
        hash.update(chunk);
      }
    }, { signal });
  } catch (err) {
    signal?.throwIfAborted();
    throw err;
  }

  const stats = await stat(filePath);
  signal?.throwIfAborted();
  return { sha256: hash.digest('hex'), size: stats.size };
}
