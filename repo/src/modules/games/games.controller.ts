import { realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Context } from 'hono';
import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import type { GameRow } from '@/db/schema';
import { deleteGame, getGameById, listGames } from '@/db/games.repository';
import type { IngestService } from '@/ingest/ingest.service';
import { isValidId } from '@/ingest/paths';
import { parseManifest } from '@/ingest/manifest';
import { isSafeImageName, mimeTypeFor } from '@/shared/images';
import { InternalError, NotFoundError } from '@/shared/errors';
import { DEFAULT_PER_PAGE, MAX_PER_PAGE, buildMeta } from '@/shared/pagination';
import { parseBody, parseQuery } from '@/shared/validate';
import { streamZip } from './download';
import { updateGameName } from './game-update';
import { toDetail, toSummary } from './games.resource';
import { listGamesSchema, updateGameSchema } from './games.validation';
import { parsePromotion } from '../promotion.validation';
import { parsePublication } from '@/ingest/publication';

export interface GamesControllerDeps {
  config: AppConfig;
  db: Database;
  ingest: IngestService;
}

export function createGamesController(deps: GamesControllerDeps) {
  const { config, db, ingest } = deps;
  const publicUrl = config.REPO_PUBLIC_URL;

  function requiredParam(c: Context, name: string): string {
    const value = c.req.param(name);
    if (!value) throw new NotFoundError('Not found');
    return value;
  }

  function getRowOrThrow(c: Context): GameRow {
    const id = requiredParam(c, 'id');
    if (!isValidId(id)) throw new NotFoundError('Game not found');
    const row = getGameById(db, id);
    if (!row) throw new NotFoundError('Game not found');
    return row;
  }

  return {
    async list(c: Context) {
      const q = parseQuery(c, listGamesSchema);
      const page = q.page;
      const perPage = Math.min(
        MAX_PER_PAGE,
        Math.max(1, q.limit ?? q.perPage ?? DEFAULT_PER_PAGE),
      );
      const { rows, total } = listGames(db, {
        filters: { search: q.search, type: q.type, status: q.status },
        page,
        perPage,
      });
      const items = rows.map((row) => toSummary(row, parseManifest(row.manifest), publicUrl));
      return c.json({ items, meta: buildMeta(page, perPage, total) });
    },

    async get(c: Context) {
      const row = getRowOrThrow(c);
      return c.json(toDetail(row, parseManifest(row.manifest), publicUrl));
    },

    async getManifest(c: Context) {
      const row = getRowOrThrow(c);
      return c.text(row.manifest, 200, { 'Content-Type': 'application/json; charset=utf-8' });
    },

    async download(c: Context) {
      const row = getRowOrThrow(c);
      const filePath = path.join(config.REPO_ZIPS_DIR, `${row.id}.zip`);
      return streamZip(c, filePath, row.id, row.name, row.sha256);
    },

    async getImage(c: Context) {
      const id = requiredParam(c, 'id');
      const file = requiredParam(c, 'file');
      if (!isValidId(id) || !isSafeImageName(file)) {
        throw new NotFoundError('Image not found');
      }
      const row = getGameById(db, id);
      if (!row) throw new NotFoundError('Game not found');

      const dir = path.join(config.REPO_IMAGES_DIR, id);
      const filePath = path.join(dir, file);
      const [realDir, realFile] = await Promise.all([
        realpath(dir).catch(() => null),
        realpath(filePath).catch(() => null),
      ]);
      if (!realDir || !realFile || !realFile.startsWith(realDir + path.sep)) {
        throw new NotFoundError('Image not found');
      }

      const stats = await stat(realFile);
      return new Response(Bun.file(realFile).stream(), {
        headers: {
          'Content-Type': mimeTypeFor(file),
          'Content-Length': String(stats.size),
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    },

    async upload(c: Context) {
      const result = await ingest.upload(c.req.raw, c.req.param('id') ? parsePublication(c) : undefined);
      const row = getGameById(db, result.id);
      if (!row) throw new InternalError();
      return c.json(toDetail(row, parseManifest(row.manifest), publicUrl), result.status);
    },

    async promote(c: Context) {
      const input = await parsePromotion(c);
      const result = await ingest.promote(input.id, input.generation, input.revision, input.expectedLatestRevision, c.req.raw.signal);
      const row = getGameById(db, result.id);
      if (!row) throw new InternalError();
      return c.json(toDetail(row, parseManifest(row.manifest), publicUrl), result.status);
    },

    async update(c: Context) {
      const id = requiredParam(c, 'id');
      const body = await parseBody(c, updateGameSchema);
      // Serialize with ingests/deletes of the same game so the
      // read-modify-write cannot interleave with them.
      const { row, manifest } = await ingest.runExclusive(id, () =>
        updateGameName({ db }, id, body.name),
      );
      return c.json(toDetail(row, manifest, publicUrl));
    },

    async remove(c: Context) {
      const row = getRowOrThrow(c);
      await ingest.remove(row.id);
      return c.body(null, 204);
    },
  };
}
