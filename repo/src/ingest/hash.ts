import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';

export interface FileHash {
  sha256: string;
  size: number;
}

/**
 * Stream a file through SHA-256 so memory stays flat regardless of file size.
 */
export async function hashFile(filePath: string): Promise<FileHash> {
  const hash = createHash('sha256');
  const reader = Bun.file(filePath).stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) hash.update(value);
    }
  } finally {
    reader.releaseLock();
  }

  const stats = await stat(filePath);
  return { sha256: hash.digest('hex'), size: stats.size };
}
