import { randomUUID } from 'node:crypto';
import { link, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { hashFile } from './hash';
import { stageUpload } from './stage-upload';

export function revisionSnapshotPath(zipDirectory: string, sha256: string): string {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid snapshot digest');
  return path.join(zipDirectory, '.revisions', `${sha256}.zip`);
}

export async function retainRevisionSnapshot(
  zipDirectory: string,
  source: string,
  expected: { sha256: string; size: number },
  signal?: AbortSignal,
): Promise<string> {
  const destination = revisionSnapshotPath(zipDirectory, expected.sha256);
  const directory = path.dirname(destination);
  await mkdir(directory, { recursive: true });
  const staged = path.join(directory, `.stage-${randomUUID()}.zip`);
  try {
    await stageUpload(source, staged, false, signal);
    const actual = await hashFile(staged, signal);
    if (actual.sha256 !== expected.sha256 || actual.size !== expected.size) {
      throw new Error('Snapshot does not match the expected digest and size');
    }
    signal?.throwIfAborted();
    try {
      await link(staged, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const retained = await hashFile(destination, signal);
      if (retained.sha256 !== expected.sha256 || retained.size !== expected.size) {
        throw new Error('Existing snapshot does not match the expected digest and size');
      }
    }
    return destination;
  } finally {
    await rm(staged, { force: true });
  }
}