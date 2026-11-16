import { rename } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

/** Only request-owned temporary files may be consumed. Scanners and other
 * ingestFile callers retain their source. Cross-device staging uses a bounded
 * streaming copy, which temporarily requires both source and destination space. */
export async function stageUpload(
  source: string, destination: string, owned: boolean, signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (owned) {
    try {
      await rename(source, destination);
      signal?.throwIfAborted();
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    }
  }
  signal?.throwIfAborted();
  try {
    await pipeline(createReadStream(source), createWriteStream(destination, { flags: 'wx' }), { signal });
  } catch (err) {
    signal?.throwIfAborted();
    throw err;
  }
  signal?.throwIfAborted();
}
