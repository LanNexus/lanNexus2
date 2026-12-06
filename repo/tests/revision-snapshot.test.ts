import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { retainRevisionSnapshot, revisionSnapshotPath } from '@/ingest/revision-snapshot';

describe('revision snapshots', () => {
  let directory: string;
  const original = Buffer.from('original archive');
  const expected = { sha256: createHash('sha256').update(original).digest('hex'), size: original.length };

  beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'repo-snapshot-')); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it('retains independent bytes and reuses an existing verified snapshot', async () => {
    const source = path.join(directory, 'current.zip');
    await writeFile(source, original);
    const snapshot = await retainRevisionSnapshot(directory, source, expected);
    expect(await retainRevisionSnapshot(directory, source, expected)).toBe(snapshot);
    await writeFile(source, 'replacement');
    expect(await readFile(snapshot)).toEqual(original);
  });

  it('rejects mismatched bytes without publishing a snapshot', async () => {
    const source = path.join(directory, 'current.zip');
    await writeFile(source, 'changed');
    await expect(retainRevisionSnapshot(directory, source, expected)).rejects.toThrow('does not match');
    expect(await readdir(path.join(directory, '.revisions'))).toEqual([]);
    expect(() => revisionSnapshotPath(directory, '../outside')).toThrow('Invalid snapshot digest');
  });

  it('rejects an existing corrupted snapshot', async () => {
    const source = path.join(directory, 'current.zip');
    await writeFile(source, original);
    const snapshot = await retainRevisionSnapshot(directory, source, expected);
    await writeFile(snapshot, 'corrupted');
    await expect(retainRevisionSnapshot(directory, source, expected)).rejects.toThrow('Existing snapshot');
  });
});