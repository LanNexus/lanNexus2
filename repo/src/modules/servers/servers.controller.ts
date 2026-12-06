import path from 'node:path';
import type { Context } from 'hono';
import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import type { ServerRow } from '@/db/schema';
import { getServerById, listServers } from '@/db/servers.repository';
import type { ServerIngestService } from '@/ingest/servers-ingest';
import { isValidId } from '@/ingest/paths';
import { parseServerManifest } from '@/ingest/server-manifest';
import { InternalError, NotFoundError } from '@/shared/errors';
import { DEFAULT_PER_PAGE, MAX_PER_PAGE, buildMeta } from '@/shared/pagination';
import { parseBody, parseQuery } from '@/shared/validate';
import { streamZip } from '../games/download';
import { updateServerName } from './server-update';
import { toDetail, toSummary } from './servers.resource';
import { listServersSchema, updateServerSchema } from './servers.validation';
import { parsePromotion } from '../promotion.validation';
import { parsePublication } from '@/ingest/publication';

export interface ServersControllerDeps {
  config: AppConfig;
  db: Database;
  ingest: ServerIngestService;
}

export function createServersController(deps: ServersControllerDeps) {
  const { config, db, ingest } = deps;
  const publicUrl = config.REPO_PUBLIC_URL;

  function requiredParam(c: Context, name: string): string {
    const value = c.req.param(name);
    if (!value) throw new NotFoundError('Not found');
    return value;
  }

  function getRowOrThrow(c: Context): ServerRow {
    const id = requiredParam(c, 'id');
    if (!isValidId(id)) throw new NotFoundError('Server not found');
    const row = getServerById(db, id);
    if (!row) throw new NotFoundError('Server not found');
    return row;
  }

  return {
    async list(c: Context) {
      const q = parseQuery(c, listServersSchema);
      const page = q.page;
      const perPage = Math.min(
        MAX_PER_PAGE,
        Math.max(1, q.limit ?? q.perPage ?? DEFAULT_PER_PAGE),
      );
      const { rows, total } = listServers(db, {
        filters: { search: q.search, gameId: q.gameId },
        page,
        perPage,
      });
      const items = rows.map((row) =>
        toSummary(row, parseServerManifest(row.manifest), publicUrl),
      );
      return c.json({ items, meta: buildMeta(page, perPage, total) });
    },

    async get(c: Context) {
      const row = getRowOrThrow(c);
      return c.json(toDetail(row, parseServerManifest(row.manifest), publicUrl));
    },

    async getManifest(c: Context) {
      const row = getRowOrThrow(c);
      return c.text(row.manifest, 200, { 'Content-Type': 'application/json; charset=utf-8' });
    },

    async download(c: Context) {
      const row = getRowOrThrow(c);
      const filePath = path.join(config.REPO_SERVER_ZIPS_DIR, `${row.id}.zip`);
      return streamZip(c, filePath, row.id, row.name, row.sha256, 'Server');
    },

    async upload(c: Context) {
      const result = await ingest.upload(c.req.raw, c.req.param('id') ? parsePublication(c) : undefined);
      const row = getServerById(db, result.id);
      if (!row) throw new InternalError();
      return c.json(toDetail(row, parseServerManifest(row.manifest), publicUrl), result.status);
    },

    async promote(c: Context) {
      const input = await parsePromotion(c);
      const result = await ingest.promote(input.id, input.generation, input.revision, input.expectedLatestRevision, c.req.raw.signal);
      const row = getServerById(db, result.id);
      if (!row) throw new InternalError();
      return c.json(toDetail(row, parseServerManifest(row.manifest), publicUrl), result.status);
    },

    async update(c: Context) {
      const id = requiredParam(c, 'id');
      const body = await parseBody(c, updateServerSchema);
      // Serialize with ingests/deletes of the same server so the
      // read-modify-write cannot interleave with them.
      const { row, manifest } = await ingest.runExclusive(id, () =>
        updateServerName({ db }, id, body.name),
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
