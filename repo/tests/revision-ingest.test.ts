import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { deleteRevisions, listRevisions, recordRevision } from '@/db/revisions.repository';
import { revisionSnapshotPath } from '@/ingest/revision-snapshot';
import { createTestContext, type TestContext, uploadForm } from './helpers/app';
import { makeGameZip, makeServerZip } from './helpers/zip';

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('revision ingest', () => {
  let context: TestContext;
  beforeEach(() => { context = createTestContext(); });
  afterEach(() => { context.cleanup(); });

  for (const kind of ['game', 'server'] as const) {
    const itemId = kind === 'game' ? 'game-1' : '7';
    const route = kind === 'game' ? '/games' : '/servers';
    const zip = (name: string) => kind === 'game'
      ? makeGameZip({ id: itemId, name }) : makeServerZip({ id: 7, name });
    const directory = () => kind === 'game' ? context.config.REPO_ZIPS_DIR : context.config.REPO_SERVER_ZIPS_DIR;
    const upload = (bytes: Uint8Array) => context.app.request(route, { method: 'POST', body: uploadForm(bytes) });

    it(`retains ${kind} versions and starts a fresh generation after deletion`, async () => {
      const first = zip('First');
      const second = zip('Second');
      expect((await upload(first)).status).toBe(201);
      const generation = listRevisions(context.db, kind, itemId)[0]!.generation;
      expect((await upload(second)).status).toBe(201);
      expect((await upload(second)).status).toBe(200);
      expect(listRevisions(context.db, kind, itemId).map((row) => row.sha256))
        .toEqual([digest(second), digest(first)]);
      expect(await readFile(revisionSnapshotPath(directory(), digest(first)))).toEqual(Buffer.from(first));
      const history = await context.app.request(`${route}/${itemId}/versions`);
      expect(history.status).toBe(200);
      expect((await history.json() as { items: Array<{ revision: number }> }).items.map((entry) => entry.revision))
        .toEqual([2, 1]);
      const versionPath = `${route}/${itemId}/versions/${generation}/1`;
      const historicalManifest = await context.app.request(`${versionPath}/manifest`);
      expect((await historicalManifest.json() as { name: string }).name).toBe('First');
      const historicalDownload = await context.app.request(`${versionPath}/download`);
      expect(Buffer.from(await historicalDownload.arrayBuffer())).toEqual(Buffer.from(first));
      expect((await context.app.request(`${route}/${itemId}`, { method: 'DELETE' })).status).toBe(204);
      expect(listRevisions(context.db, kind, itemId)).toEqual([]);
      expect((await upload(first)).status).toBe(201);
      expect(listRevisions(context.db, kind, itemId)[0]!.generation).not.toBe(generation);
      expect((await context.app.request(`${versionPath}/download`)).status).toBe(404);
    });

    it(`backfills a legacy ${kind} before publishing changed bytes`, async () => {
      const first = zip('First');
      const second = zip('Second');
      expect((await upload(first)).status).toBe(201);
      deleteRevisions(context.db, kind, itemId);
      expect((await context.app.request(`${route}/${itemId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Locally renamed' }),
      })).status).toBe(200);
      expect((await upload(second)).status).toBe(201);
      const revisions = listRevisions(context.db, kind, itemId);
      expect(revisions.map((row) => row.sha256))
        .toEqual([digest(second), digest(first)]);
      expect(JSON.parse(revisions[1]!.manifest).name).toBe('First');
    });

    it(`refuses to fabricate a legacy ${kind} revision when its ZIP changed`, async () => {
      const first = zip('First');
      expect((await upload(first)).status).toBe(201);
      deleteRevisions(context.db, kind, itemId);
      await writeFile(path.join(directory(), `${itemId}.zip`), zip('External change'));
      expect((await upload(zip('Second'))).status).toBe(500);
      expect(listRevisions(context.db, kind, itemId)).toEqual([]);
    });

    it(`bounds ${kind} history pages and rejects invalid revisions`, async () => {
      const first = zip('First');
      expect((await upload(first)).status).toBe(201);
      const generation = listRevisions(context.db, kind, itemId)[0]!.generation;
      for (let index = 2; index <= 102; index++) {
        recordRevision(context.db, { kind, itemId, sha256: digest(first), size: first.length, manifest: '{}' }, { force: true });
      }
      const response = await context.app.request(`${route}/${itemId}/versions`);
      const page = await response.json() as { items: Array<{ revision: number }>; nextBefore: number | null };
      expect(page.items).toHaveLength(100);
      expect(page.items[0]!.revision).toBe(102);
      expect(page.nextBefore).toBe(3);
      const next = await context.app.request(`${route}/${itemId}/versions?before=${page.nextBefore}`);
      expect((await next.json() as { items: Array<{ revision: number }> }).items.map((entry) => entry.revision))
        .toEqual([2, 1]);
      expect((await context.app.request(`${route}/${itemId}/versions?before=0`)).status).toBe(400);
      expect((await context.app.request(`${route}/${itemId}/versions/${generation}/0/download`)).status).toBe(404);
      expect((await context.app.request(`${route}/missing/versions`)).status).toBe(404);
    });
  }
});