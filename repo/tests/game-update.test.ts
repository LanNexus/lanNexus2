import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { deleteGame, getGameById, updateGame } from '@/db/games.repository';
import { createIngestService } from '@/ingest/ingest.service';
import { parseManifest } from '@/ingest/manifest';
import { updateGameNameAndIcon } from '@/modules/games/game-update';
import { InternalError, NotFoundError, ValidationError } from '@/shared/errors';
import { cleanupIcon } from '@/shared/image-upload';
import { createTestContext, TestContext, uploadForm } from './helpers/app';
import { JPG_BYTES, makeGameZip, makeManifest, PNG_BYTES } from './helpers/zip';

describe('updateGame repository', () => {
  let ctx: TestContext;
  const id = 'game-1';

  beforeEach(async () => {
    ctx = createTestContext();
    const res = await ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(makeGameZip({ id, name: 'Game One' })),
    });
    expect(res.status).toBe(201);
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('returns true when the row exists and writes only the editable columns', () => {
    const before = getGameById(ctx.db, id);
    const updatedAt = '2026-02-02T00:00:00.000Z';

    const result = updateGame(ctx.db, id, {
      name: 'Edited',
      icon: 'images/new.png',
      manifest: '{"id":"game-1"}',
      updatedAt,
    });

    expect(result).toBe(true);
    const after = getGameById(ctx.db, id);
    expect(after?.name).toBe('Edited');
    expect(after?.icon).toBe('images/new.png');
    expect(after?.manifest).toBe('{"id":"game-1"}');
    expect(after?.updated_at).toBe(updatedAt);
    expect(after?.sha256).toBe(before?.sha256);
    expect(after?.size).toBe(before?.size);
    expect(after?.created_at).toBe(before?.created_at);
    expect(after?.ingested_at).toBe(before?.ingested_at);
  });

  it('returns false for an unknown id', () => {
    const result = updateGame(ctx.db, 'missing', {
      name: 'Edited',
      icon: null,
      manifest: '{}',
      updatedAt: '2026-02-02T00:00:00.000Z',
    });

    expect(result).toBe(false);
  });
});

describe('updateGameNameAndIcon', () => {
  let ctx: TestContext;
  const id = 'game-1';

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  async function seed(images: Record<string, Uint8Array> = {}): Promise<void> {
    const res = await ctx.app.request('/games', {
      method: 'POST',
      body: uploadForm(makeGameZip({ id, name: 'Game One' }, images)),
    });
    expect(res.status).toBe(201);
  }

  function imageEntries(): string[] {
    try {
      return readdirSync(path.join(ctx.config.REPO_IMAGES_DIR, id));
    } catch {
      return [];
    }
  }

  it('rejects an invalid or unknown id', async () => {
    const invalid = await updateGameNameAndIcon(
      { config: ctx.config, db: ctx.db },
      'bad.id',
      { name: 'New Name' },
    ).catch((err: unknown) => err);
    expect(invalid).toBeInstanceOf(NotFoundError);

    const unknown = await updateGameNameAndIcon(
      { config: ctx.config, db: ctx.db },
      'missing',
      { name: 'New Name' },
    ).catch((err: unknown) => err);
    expect(unknown).toBeInstanceOf(NotFoundError);
  });

  it('rejects an empty update', async () => {
    await seed();

    const missing = await updateGameNameAndIcon(
      { config: ctx.config, db: ctx.db },
      id,
      {},
    ).catch((err: unknown) => err);
    expect(missing).toBeInstanceOf(ValidationError);
    expect((missing as Error).message).toBe('Nothing to update');

    const emptyIcon = await updateGameNameAndIcon(
      { config: ctx.config, db: ctx.db },
      id,
      { icon: new Blob([]) },
    ).catch((err: unknown) => err);
    expect(emptyIcon).toBeInstanceOf(ValidationError);
    expect((emptyIcon as Error).message).toBe('Nothing to update');
  });

  it('preserves the manifest icon and its file when only the name changes', async () => {
    await seed({ 'icon.png': PNG_BYTES });

    const result = await updateGameNameAndIcon(
      { config: ctx.config, db: ctx.db },
      id,
      { name: 'Renamed' },
    );

    expect(result.row.name).toBe('Renamed');
    expect(result.manifest.icon).toBe('images/icon.png');
    expect(getGameById(ctx.db, id)?.icon).toBe('images/icon.png');
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, id, 'icon.png'))).toBe(true);
  });

  it('preserves the manifest name when only the icon changes', async () => {
    await seed();

    const result = await updateGameNameAndIcon(
      { config: ctx.config, db: ctx.db },
      id,
      { icon: new Blob([PNG_BYTES], { type: 'image/png' }) },
    );

    expect(result.row.name).toBe('Game One');
    expect(result.manifest.name).toBe('Game One');
    expect(result.manifest.icon).toMatch(/^images\/icon-[A-Za-z0-9_-]+\.png$/);
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, id, String(result.manifest.icon).slice('images/'.length)))).toBe(true);
  });

  it('rolls back the staged icon when the database write fails', async () => {
    await seed();
    ctx.db
      .query(
        `CREATE TRIGGER fail_game_update BEFORE UPDATE ON games
         WHEN NEW.name = 'Trigger Fail'
         BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`,
      )
      .run();

    const err = await updateGameNameAndIcon(
      { config: ctx.config, db: ctx.db },
      id,
      { name: 'Trigger Fail', icon: new Blob([JPG_BYTES], { type: 'image/jpeg' }) },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(InternalError);
    expect((err as { code?: string }).code).toBe('INTERNAL_ERROR');
    expect(imageEntries()).toEqual([]);
    expect(getGameById(ctx.db, id)?.name).toBe('Game One');
  });

  it('rolls back the staged icon when the row disappears between read and write', async () => {
    await seed();

    // updateGameNameAndIcon suspends on parsing the icon blob, so deleting the
    // row here lands between its initial read and its UPDATE.
    const pending = updateGameNameAndIcon(
      { config: ctx.config, db: ctx.db },
      id,
      { name: 'Renamed', icon: new Blob([PNG_BYTES], { type: 'image/png' }) },
    );
    deleteGame(ctx.db, id);

    const err = await pending.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect(getGameById(ctx.db, id)).toBeUndefined();
    expect(imageEntries()).toEqual([]);
  });
});

describe('cleanupIcon reference check', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function writeOldIcon(): string {
    const dir = path.join(ctx.config.REPO_IMAGES_DIR, 'game-1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'old.png'), PNG_BYTES);
    return 'images/old.png';
  }

  it('removes the previous icon when nothing in the manifest references it', async () => {
    const oldValue = writeOldIcon();
    const manifest = parseManifest(
      JSON.stringify(makeManifest({ id: 'game-1', icon: 'images/new.png' })),
    );

    await cleanupIcon(ctx.config.REPO_IMAGES_DIR, 'game-1', oldValue, manifest);

    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'old.png'))).toBe(false);
  });

  it('keeps the previous icon referenced by a nested passthrough field', async () => {
    const oldValue = writeOldIcon();
    const manifest = parseManifest(
      JSON.stringify(
        makeManifest({
          id: 'game-1',
          icon: 'images/new.png',
          gallery: { items: [{ url: oldValue }] },
          screenshots: [oldValue],
        }),
      ),
    );

    await cleanupIcon(ctx.config.REPO_IMAGES_DIR, 'game-1', oldValue, manifest);

    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, 'game-1', 'old.png'))).toBe(true);
  });
});

describe('IngestService.runExclusive', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  function createService() {
    return createIngestService({ config: ctx.config, db: ctx.db });
  }

  it('serializes tasks for the same id', async () => {
    const ingest = createService();
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = ingest.runExclusive('game-1', async () => {
      order.push('first:start');
      await gate;
      order.push('first:end');
    });
    const second = ingest.runExclusive('game-1', async () => {
      order.push('second:start');
      order.push('second:end');
    });

    release();
    await Promise.all([first, second]);

    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });

  it('runs tasks for different ids concurrently', async () => {
    const ingest = createService();
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = ingest.runExclusive('game-a', async () => {
      order.push('a:start');
      await gate;
      order.push('a:end');
    });
    const second = ingest.runExclusive('game-b', async () => {
      order.push('b:start');
      order.push('b:end');
    });

    release();
    await Promise.all([first, second]);

    expect(order[0]).toBe('a:start');
    expect(order.indexOf('b:end')).toBeLessThan(order.indexOf('a:end'));
  });

  it('does not let a failed task poison later tasks for the same id', async () => {
    const ingest = createService();

    const failing = ingest.runExclusive('game-1', async () => {
      throw new Error('boom');
    });
    await expect(failing).rejects.toThrow('boom');

    const next = await ingest.runExclusive('game-1', async () => 'ok');
    expect(next).toBe('ok');
  });
});
