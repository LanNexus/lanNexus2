import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { listRevisions, recordRevision } from '@/db/revisions.repository';
import { acquireIngest } from '@/ingest/admission';
import { createIngestService } from '@/ingest/ingest.service';
import { createServerIngestService } from '@/ingest/servers-ingest';
import { createTestContext, type TestContext, uploadForm } from './helpers/app';
import { makeGameZip, makeServerZip, makeZip, PNG_BYTES } from './helpers/zip';

describe('targeted revision publication', () => {
  let context: TestContext;
  beforeEach(() => { context = createTestContext({ REPO_AUTH_TOKEN: 'test-token' }); });
  afterEach(() => { context.cleanup(); });

  for (const kind of ['game', 'server'] as const) {
    const id = kind === 'game' ? 'game-1' : '7';
    const route = kind === 'game' ? '/games' : '/servers';
    const auth = { Authorization: 'Bearer test-token' };
    const zip = (name: string, itemId = id) => kind === 'game'
      ? makeGameZip({ id: itemId, name }, { 'icon.png': PNG_BYTES })
      : makeServerZip({ id: itemId, name });
    const upload = (bytes: Uint8Array) => context.app.request(route, { method: 'POST', headers: auth, body: uploadForm(bytes) });
    const publish = (bytes: Uint8Array, generation: string, revision: string, itemId = id, headers: Record<string, string> = auth) =>
      context.app.request(`${route}/${itemId}/versions`, {
        method: 'POST', headers: { ...headers, 'X-Repo-Generation': generation, 'X-Repo-Expected-Revision': revision },
        body: uploadForm(bytes),
      });
    const current = () => listRevisions(context.db, kind, id)[0]!;
    const state = async () => ({
      rows: context.db.query(`SELECT * FROM ${kind === 'game' ? 'games' : 'servers'} ORDER BY id`).all(),
      items: context.db.query('SELECT * FROM repository_items ORDER BY kind, item_id').all(),
      revisions: context.db.query('SELECT * FROM repository_revisions ORDER BY kind, item_id, revision').all(),
      bytes: Buffer.from(await (await context.app.request(`${route}/${id}/download`)).arrayBuffer()),
      image: kind === 'game' ? await readFile(path.join(context.config.REPO_IMAGES_DIR, id, 'icon.png')) : null,
    });

    it(`publishes changed ${kind} bytes and accepts current bytes idempotently`, async () => {
      const first = zip('First');
      const second = zip('Second');
      expect((await upload(first)).status).toBe(201);
      const generation = current().generation;
      expect((await publish(first, generation, '1')).status).toBe(200);
      expect(listRevisions(context.db, kind, id)).toHaveLength(1);
      const response = await publish(second, generation, '1');
      expect(response.status).toBe(201);
      expect((await response.json() as { name: string }).name).toBe('Second');
      expect(current().revision).toBe(2);
      expect((await state()).bytes).toEqual(Buffer.from(second));
      expect((await publish(second, generation, '2')).status).toBe(200);
      expect(current().revision).toBe(2);
    });

    it(`rejects invalid and stale ${kind} targets without changing catalog or current bytes`, async () => {
      await upload(zip('First'));
      await upload(zip('Second'));
      const generation = current().generation;
      const before = await state();
      const cases: Array<[Uint8Array, string, string, string, Record<string, string>, number]> = [
        [zip('Other', 'other'), generation, '2', id, auth, 400],
        [zip('New'), randomUUID(), '2', id, auth, 409],
        [zip('New'), generation, '1', id, auth, 409],
        [zip('New'), generation, '2', 'missing', auth, 404],
        [zip('New'), '', '2', id, auth, 400],
        [zip('New'), generation.toUpperCase(), '2', id, auth, 400],
        [zip('New'), generation, '0', id, auth, 400],
        [zip('New'), generation, '01', id, auth, 400],
        [zip('New'), generation, '1.0', id, auth, 400],
        [zip('New'), generation, '9007199254740992', id, auth, 400],
        [zip('New'), generation, '', id, auth, 400],
        [zip('New'), generation, '2', id, {}, 401],
        [makeZip({ 'wrong.json': '{}' }), generation, '2', id, auth, 400],
      ];
      for (const [bytes, version, revision, itemId, headers, status] of cases) {
        expect((await publish(bytes, version, revision, itemId, headers)).status).toBe(status);
        expect(await state()).toEqual(before);
      }
    });

    it(`rejects a recreated ${kind} generation`, async () => {
      await upload(zip('First'));
      const oldGeneration = current().generation;
      expect((await context.app.request(`${route}/${id}`, { method: 'DELETE', headers: auth })).status).toBe(204);
      await upload(zip('Recreated'));
      expect(current().generation).not.toBe(oldGeneration);
      const before = await state();
      expect((await publish(zip('New'), oldGeneration, '1')).status).toBe(409);
      expect(await state()).toEqual(before);
    });

    it(`serializes competing ${kind} publications`, async () => {
      await upload(zip('First'));
      const generation = current().generation;
      const responses = await Promise.all([
        publish(zip('Second'), generation, '1'),
        publish(zip('Third'), generation, '1'),
      ]);
      expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
      expect(listRevisions(context.db, kind, id)).toHaveLength(2);
    });

    it(`enforces admission and upload limits for ${kind}`, async () => {
      await upload(zip('First'));
      const generation = current().generation;
      const before = await state();
      const releaseFirst = acquireIngest();
      const releaseSecond = acquireIngest();
      try {
        expect((await publish(zip('New'), generation, '1')).status).toBe(503);
      } finally {
        releaseFirst();
        releaseSecond();
      }
      context.config.REPO_MAX_UPLOAD_BYTES = 100;
      expect((await publish(zip('New'), generation, '1')).status).toBe(400);
      context.config.REPO_MAX_UPLOAD_BYTES = 2147483648;
      context.config.REPO_ZIP_MAX_ENTRIES = 1;
      const tooManyEntries = kind === 'game'
        ? zip('New')
        : makeServerZip({ id, name: 'New' }, { 'extra.txt': 'extra' });
      expect((await publish(tooManyEntries, generation, '1')).status).toBe(400);
      expect(await state()).toEqual(before);
    });

    it(`rechecks ${kind} revision after waiting for the item lock`, async () => {
      await upload(zip('First'));
      const latest = current();
      const service = kind === 'game'
        ? createIngestService({ config: context.config, db: context.db })
        : createServerIngestService({ config: context.config, db: context.db });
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
      const request = new Request('http://test.local/upload', { method: 'POST', body: uploadForm(zip('Next')) });
      const pending = service.upload(request, { id, generation: latest.generation, expectedRevision: 1 });
      await queued;
      recordRevision(context.db, { kind, itemId: id, sha256: latest.sha256, size: latest.size, manifest: latest.manifest }, { force: true });
      const before = await state();
      releaseLock();
      await blocker;
      await expect(pending).rejects.toMatchObject({ statusCode: 409 });
      expect(await state()).toEqual(before);
    });

    it(`rechecks ${kind} revision after staging and rolls back current files`, async () => {
      const first = zip('First');
      const next = zip('Next');
      await upload(first);
      const latest = current();
      const service = kind === 'game'
        ? createIngestService({ config: context.config, db: context.db })
        : createServerIngestService({ config: context.config, db: context.db });
      const directory = kind === 'game' ? context.config.REPO_ZIPS_DIR : context.config.REPO_SERVER_ZIPS_DIR;
      const finalPath = path.join(directory, `${id}.zip`);
      const request = new Request('http://test.local/upload', { method: 'POST', body: uploadForm(next) });
      const originalCheck = request.signal.throwIfAborted.bind(request.signal);
      let changed = false;
      request.signal.throwIfAborted = () => {
        originalCheck();
        if (!changed && existsSync(finalPath) && readFileSync(finalPath).equals(Buffer.from(next))) {
          changed = true;
          recordRevision(context.db, { kind, itemId: id, sha256: latest.sha256, size: latest.size, manifest: latest.manifest }, { force: true });
        }
      };
      await expect(service.upload(request, { id, generation: latest.generation, expectedRevision: 1 }))
        .rejects.toMatchObject({ statusCode: 409 });
      expect(changed).toBe(true);
      expect(current().revision).toBe(2);
      expect(await readFile(finalPath)).toEqual(Buffer.from(first));
      expect((await state()).bytes).toEqual(Buffer.from(first));
    });

    it(`passes the request cancellation signal through ${kind} publication`, async () => {
      await upload(zip('First'));
      const before = await state();
      const service = kind === 'game'
        ? createIngestService({ config: context.config, db: context.db })
        : createServerIngestService({ config: context.config, db: context.db });
      const controller = new AbortController();
      controller.abort();
      const request = new Request('http://test.local/upload', { method: 'POST', body: uploadForm(zip('Next')), signal: controller.signal });
      await expect(service.upload(request, { id, generation: current().generation, expectedRevision: 1 })).rejects.toBeDefined();
      expect(await state()).toEqual(before);
    });
  }
});