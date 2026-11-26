import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { getGameById, updateGame } from '@/db/games.repository';
import { createIngestService } from '@/ingest/ingest.service';
import { parseManifest } from '@/ingest/manifest';
import { updateGameName, updateGameNameAndIcon } from '@/modules/games/game-update';
import { InternalError, NotFoundError, ValidationError } from '@/shared/errors';
import { createTestContext, TestContext, uploadForm } from './helpers/app';
import { makeGameZip, PNG_BYTES } from './helpers/zip';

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
      icon: before?.icon ?? null,
      manifest: '{"id":"game-1"}',
      updatedAt,
    });

    expect(result).toBe(true);
    const after = getGameById(ctx.db, id);
    expect(after?.name).toBe('Edited');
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

describe('updateGameName', () => {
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

  it('rejects an invalid or unknown id', async () => {
    const invalid = await updateGameName({ db: ctx.db }, 'bad.id', 'New Name').catch(
      (err: unknown) => err,
    );
    expect(invalid).toBeInstanceOf(NotFoundError);

    const unknown = await updateGameName({ db: ctx.db }, 'missing', 'New Name').catch(
      (err: unknown) => err,
    );
    expect(unknown).toBeInstanceOf(NotFoundError);
  });

  it('rejects an empty or overlong name', async () => {
    await seed();

    for (const name of ['', '   ', 'x'.repeat(256)]) {
      const result = await updateGameName({ db: ctx.db }, id, name).catch(
        (err: unknown) => err,
      );
      expect(result).toBeInstanceOf(ValidationError);
    }

    expect(getGameById(ctx.db, id)?.name).toBe('Game One');
  });

  it('renames the game and advances the manifest updatedAt', async () => {
    await seed();
    const before = parseManifest(getGameById(ctx.db, id)?.manifest ?? '');

    const result = await updateGameName({ db: ctx.db }, id, 'Renamed');

    expect(result.row.name).toBe('Renamed');
    expect(result.manifest.name).toBe('Renamed');
    expect(getGameById(ctx.db, id)?.name).toBe('Renamed');
    expect(Date.parse(result.manifest.updatedAt ?? '')).toBeGreaterThan(
      Date.parse(before.updatedAt ?? ''),
    );
  });

  it('preserves the manifest icon and its file when only the name changes', async () => {
    await seed({ 'icon.png': PNG_BYTES });

    const result = await updateGameName({ db: ctx.db }, id, 'Renamed');

    expect(result.row.name).toBe('Renamed');
    expect(result.manifest.icon).toBe('images/icon.png');
    expect(getGameById(ctx.db, id)?.icon).toBe('images/icon.png');
    expect(existsSync(path.join(ctx.config.REPO_IMAGES_DIR, id, 'icon.png'))).toBe(true);
  });

  it('throws InternalError when the database write fails', async () => {
    await seed();
    ctx.db
      .query(
        `CREATE TRIGGER fail_game_update BEFORE UPDATE ON games
         WHEN NEW.name = 'Trigger Fail'
         BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`,
      )
      .run();

    const err = await updateGameName({ db: ctx.db }, id, 'Trigger Fail').catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(InternalError);
    expect((err as { code?: string }).code).toBe('INTERNAL_ERROR');
    expect(getGameById(ctx.db, id)?.name).toBe('Game One');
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

  function iconEntries(): string[] {
    try {
      return readdirSync(path.join(ctx.config.REPO_IMAGES_DIR, id));
    } catch {
      return [];
    }
  }

  it('uploads an icon, updates both representations, and removes the old icon', async () => {
    await seed({ 'icon.png': PNG_BYTES });

    const result = await updateGameNameAndIcon({ config: ctx.config, db: ctx.db }, id, {
      icon: new Blob([PNG_BYTES]),
    });

    expect(result.row.name).toBe('Game One');
    expect(result.row.icon).toMatch(/^images\/icon-[A-Za-z0-9_-]+\.png$/);
    expect(result.manifest.icon).toBe(result.row.icon);
    expect(iconEntries()).not.toContain('icon.png');
    expect(iconEntries().some((name) => name.startsWith('icon-'))).toBe(true);
  });

  it('preserves the supplied name/icon counterpart', async () => {
    await seed({ 'icon.png': PNG_BYTES });

    const nameOnly = await updateGameNameAndIcon({ config: ctx.config, db: ctx.db }, id, {
      name: 'Renamed',
    });
    expect(nameOnly.row.name).toBe('Renamed');
    expect(nameOnly.row.icon).toBe('images/icon.png');

    const iconOnly = await updateGameNameAndIcon({ config: ctx.config, db: ctx.db }, id, {
      icon: new Blob([PNG_BYTES]),
    });
    expect(iconOnly.manifest.name).toBe('Renamed');
  });

  it('rejects an empty update', async () => {
    await seed();
    const err = await updateGameNameAndIcon(
      { config: ctx.config, db: ctx.db },
      id,
      {},
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
  });

  it('rolls back a staged icon when the database write fails', async () => {
    await seed();
    ctx.db
      .query(
        `CREATE TRIGGER fail_icon_update BEFORE UPDATE ON games
         WHEN NEW.name = 'Trigger Fail'
         BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`,
      )
      .run();

    const err = await updateGameNameAndIcon({ config: ctx.config, db: ctx.db }, id, {
      name: 'Trigger Fail',
      icon: new Blob([PNG_BYTES]),
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(InternalError);
    expect(getGameById(ctx.db, id)?.name).toBe('Game One');
    expect(iconEntries().some((name) => name.startsWith('icon-'))).toBe(false);
  });
});
