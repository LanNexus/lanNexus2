import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { deleteRevisions, listRevisions, recordRevision } from '@/db/revisions.repository';
import { createIngestService } from '@/ingest/ingest.service';
import { createServerIngestService } from '@/ingest/servers-ingest';
import { revisionSnapshotPath } from '@/ingest/revision-snapshot';
import { acquireIngest } from '@/ingest/admission';
import { createTestContext, type TestContext, uploadForm } from './helpers/app';
import { makeGameZip, makeServerZip, PNG_BYTES } from './helpers/zip';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function files(directory: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function visit(current: string, prefix: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const name = path.join(prefix, entry.name);
      if (entry.isDirectory()) await visit(path.join(current, entry.name), name);
      else result[name] = (await readFile(path.join(current, entry.name))).toString('base64');
    }
  }
  await visit(directory, '');
  return result;
}

describe('revision promotion', () => {
  let context: TestContext;
  beforeEach(() => { context = createTestContext({ REPO_AUTH_TOKEN: 'test-token' }); });
  afterEach(() => { context.cleanup(); });

  for (const kind of ['game', 'server'] as const) {
    const id = kind === 'game' ? 'game-1' : '7';
    const route = kind === 'game' ? '/games' : '/servers';
    const headers = { Authorization: 'Bearer test-token' };
    const zip = (name: string) => kind === 'game'
      ? makeGameZip({ id, name }, { 'icon.png': PNG_BYTES })
      : makeServerZip({ id: 7, name });
    const directory = () => kind === 'game' ? context.config.REPO_ZIPS_DIR : context.config.REPO_SERVER_ZIPS_DIR;
    const upload = (bytes: Uint8Array) => context.app.request(route, { method: 'POST', headers, body: uploadForm(bytes) });
    const promote = (itemId: string, generation: string, revision: string | number, body: unknown, auth = true) =>
      context.app.request(`${route}/${itemId}/versions/${generation}/${revision}/promote`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? headers : {}) },
        body: JSON.stringify(body),
      });
    const state = async () => ({
      row: context.db.query(`SELECT * FROM ${kind === 'game' ? 'games' : 'servers'} WHERE id = ?`).get(id),
      item: context.db.query('SELECT * FROM repository_items WHERE kind = ? AND item_id = ?').get(kind, id),
      revisions: listRevisions(context.db, kind, id),
      zips: await files(directory()),
      images: await files(context.config.REPO_IMAGES_DIR),
      temporary: await files(context.config.REPO_TMP_DIR),
    });

    it(`promotes old and current ${kind} bytes as new revisions`, async () => {
      const first = zip('First');
      const second = zip('Second');
      expect((await upload(first)).status).toBe(201);
      expect((await upload(second)).status).toBe(201);
      const generation = listRevisions(context.db, kind, id)[0]!.generation;
      const response = await promote(id, generation, 1, { expectedLatestRevision: 2 });
      expect(response.status).toBe(201);
      expect((await response.json() as { name: string }).name).toBe('First');
      expect(Buffer.from(await (await context.app.request(`${route}/${id}/download`)).arrayBuffer())).toEqual(Buffer.from(first));
      expect(await readFile(revisionSnapshotPath(directory(), digest(first)))).toEqual(Buffer.from(first));
      expect(listRevisions(context.db, kind, id).map((row) => row.sha256)).toEqual([digest(first), digest(second), digest(first)]);
      expect((await promote(id, generation, 3, { expectedLatestRevision: 3 })).status).toBe(201);
      const revisions = listRevisions(context.db, kind, id);
      expect(revisions.map((row) => row.revision)).toEqual([4, 3, 2, 1]);
      expect(revisions[0]!.manifest).toBe(revisions[3]!.manifest);
      expect(await readFile(revisionSnapshotPath(directory(), digest(first)))).toEqual(Buffer.from(first));
      expect((await upload(first)).status).toBe(200);
      expect(listRevisions(context.db, kind, id)).toHaveLength(4);
    });

    it(`rejects invalid or stale ${kind} promotions without changing state`, async () => {
      await upload(zip('First'));
      await upload(zip('Second'));
      const generation = listRevisions(context.db, kind, id)[0]!.generation;
      const before = await state();
      const cases: Array<[string, string, string | number, unknown, boolean, number]> = [
        [id, 'stale-generation', 1, { expectedLatestRevision: 2 }, true, 409],
        [id, generation, 1, { expectedLatestRevision: 1 }, true, 409],
        ['missing', generation, 1, { expectedLatestRevision: 2 }, true, 404],
        [id, generation, 999, { expectedLatestRevision: 2 }, true, 404],
        [id, generation, '0', { expectedLatestRevision: 2 }, true, 404],
        [id, generation, 1, {}, true, 400],
        [id, generation, 1, { expectedLatestRevision: 0 }, true, 400],
        [id, generation, 1, { expectedLatestRevision: '2' }, true, 400],
        [id, generation, 1, { expectedLatestRevision: 2 }, false, 401],
      ];
      for (const [itemId, version, revision, body, auth, status] of cases) {
        expect((await promote(itemId, version, revision, body, auth)).status).toBe(status);
        expect(await state()).toEqual(before);
      }
    });

    for (const race of ['latest', 'generation', 'target'] as const) {
    it(`rechecks ${kind} ${race} after waiting for the commit mutex`, async () => {
      await upload(zip('First'));
      await upload(zip('Second'));
      const service = kind === 'game'
        ? createIngestService({ config: context.config, db: context.db })
        : createServerIngestService({ config: context.config, db: context.db });
      const current = listRevisions(context.db, kind, id)[0]!;
      let releaseLock!: () => void;
      let lockAcquired!: () => void;
      const locked = new Promise<void>((resolve) => { lockAcquired = resolve; });
      const hold = new Promise<void>((resolve) => { releaseLock = resolve; });
      const original = service.runExclusive.bind(service);
      const blocker = original(id, async () => { lockAcquired(); await hold; });
      await locked;
      let notifyQueued!: () => void;
      const queued = new Promise<void>((resolve) => { notifyQueued = resolve; });
      service.runExclusive = <T>(key: string, action: () => Promise<T>) => {
        notifyQueued();
        return original(key, action);
      };
      const before = await state();
      const pending = service.promote(id, current.generation, 1, 2);
      await queued;
      if (race === 'generation') deleteRevisions(context.db, kind, id);
      if (race === 'target') {
        context.db.query('UPDATE repository_revisions SET sha256 = ?, size = ? WHERE kind = ? AND item_id = ? AND revision = 1')
          .run(current.sha256, current.size, kind, id);
      } else {
        recordRevision(context.db, { kind, itemId: id, sha256: current.sha256, size: current.size, manifest: current.manifest }, { force: true });
      }
      before.revisions = listRevisions(context.db, kind, id);
      before.item = context.db.query('SELECT * FROM repository_items WHERE kind = ? AND item_id = ?').get(kind, id);
      releaseLock();
      await blocker;
      await expect(pending).rejects.toMatchObject({ statusCode: race === 'target' ? 400 : 409 });
      expect(await state()).toEqual(before);
    });
    }

    it(`rolls back ${kind} files and database on revision commit failure`, async () => {
      await upload(zip('First'));
      await upload(zip('Second'));
      const generation = listRevisions(context.db, kind, id)[0]!.generation;
      const before = await state();
      context.db.exec("CREATE TRIGGER reject_promotion BEFORE INSERT ON repository_revisions BEGIN SELECT RAISE(ABORT, 'rejected'); END");
      expect((await promote(id, generation, 1, { expectedLatestRevision: 2 })).status).toBe(500);
      expect(await state()).toEqual(before);
    });

    it(`rejects a changed ${kind} snapshot without publishing it`, async () => {
      const first = zip('First');
      await upload(first);
      await upload(zip('Second'));
      const generation = listRevisions(context.db, kind, id)[0]!.generation;
      await writeFile(revisionSnapshotPath(directory(), digest(first)), zip('Tampered'));
      const before = await state();
      expect((await promote(id, generation, 1, { expectedLatestRevision: 2 })).status).toBe(400);
      expect(await state()).toEqual(before);
    });

    it(`honors cancellation and shared admission for ${kind} promotion`, async () => {
      await upload(zip('First'));
      const generation = listRevisions(context.db, kind, id)[0]!.generation;
      const before = await state();
      const service = kind === 'game'
        ? createIngestService({ config: context.config, db: context.db })
        : createServerIngestService({ config: context.config, db: context.db });
      const aborted = new AbortController();
      aborted.abort();
      await expect(service.promote(id, generation, 1, 1, aborted.signal)).rejects.toBeDefined();
      const releaseFirst = acquireIngest();
      const releaseSecond = acquireIngest();
      try {
        expect((await promote(id, generation, 1, { expectedLatestRevision: 1 })).status).toBe(503);
      } finally {
        releaseFirst();
        releaseSecond();
      }
      expect(await state()).toEqual(before);
    });
  }
});