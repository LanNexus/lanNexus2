import type { Database } from 'bun:sqlite';
import type { ServerRow } from './schema';

export interface ServerFilters {
  search?: string;
  gameId?: string;
}

export interface ServerListParams {
  filters: ServerFilters;
  page: number;
  perPage: number;
}

export interface ServerListResult {
  rows: ServerRow[];
  total: number;
}

type QueryParams = Record<string, string | number>;

interface WhereClause {
  clause: string;
  params: QueryParams;
}

/**
 * Build a WHERE clause and its named parameters. Bun's SQLite driver requires
 * the parameter prefix (@) in object keys, so keys are stored with it.
 */
function buildWhere(filters: ServerFilters): WhereClause {
  const conditions: string[] = [];
  const params: QueryParams = {};

  if (filters.search) {
    conditions.push('(name LIKE @search OR game_name LIKE @search)');
    params['@search'] = `%${filters.search}%`;
  }
  if (filters.gameId) {
    conditions.push('game_id = @gameId');
    params['@gameId'] = filters.gameId;
  }

  return {
    clause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

export function listServers(
  db: Database,
  { filters, page, perPage }: ServerListParams,
): ServerListResult {
  const { clause, params } = buildWhere(filters);
  const totalRow = db.query(`SELECT COUNT(*) AS total FROM servers ${clause}`).get(params) as
    | { total: number }
    | undefined;
  const rows = db
    .query(
      `SELECT * FROM servers ${clause} ORDER BY name ASC, updated_at DESC LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, '@limit': perPage, '@offset': (page - 1) * perPage }) as ServerRow[];

  return { rows, total: totalRow?.total ?? 0 };
}

export function getServerById(db: Database, id: string): ServerRow | undefined {
  const row = db.query('SELECT * FROM servers WHERE id = ?').get(id) as ServerRow | null;
  return row ?? undefined;
}

export function getAllServerIds(db: Database): string[] {
  const rows = db.query('SELECT id FROM servers').all() as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

export function countAllServers(db: Database): number {
  const row = db.query('SELECT COUNT(*) AS total FROM servers').get() as
    | { total: number }
    | undefined;
  return row?.total ?? 0;
}

export interface UpsertServerInput {
  id: string;
  name: string;
  gameId: string | null;
  gameName: string | null;
  manifest: string;
  sha256: string;
  size: number;
  updatedAt: string;
  createdAt: string;
  ingestedAt: string;
}

/**
 * Insert or update a server row keyed by id. created_at and ingested_at are only
 * written on insert so re-ingesting a server does not lose the original
 * timestamp.
 */
export function upsertServer(db: Database, input: UpsertServerInput): void {
  db.query(
    `INSERT INTO servers (
       id, name, game_id, game_name, manifest, sha256, size,
       updated_at, created_at, ingested_at
     ) VALUES (
       @id, @name, @gameId, @gameName, @manifest, @sha256, @size,
       @updatedAt, @createdAt, @ingestedAt
     )
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       game_id = excluded.game_id,
       game_name = excluded.game_name,
       manifest = excluded.manifest,
       sha256 = excluded.sha256,
       size = excluded.size,
       updated_at = excluded.updated_at
    `,
  ).run({
    '@id': input.id,
    '@name': input.name,
    '@gameId': input.gameId,
    '@gameName': input.gameName,
    '@manifest': input.manifest,
    '@sha256': input.sha256,
    '@size': input.size,
    '@updatedAt': input.updatedAt,
    '@createdAt': input.createdAt,
    '@ingestedAt': input.ingestedAt,
  });
}

export interface UpdateServerData {
  name: string;
  manifest: string;
  updatedAt: string;
}

/**
 * Apply a manual metadata edit. Only the name and stored manifest are written;
 * ingest-derived values (sha256, size, timestamps) stay untouched.
 */
export function updateServer(db: Database, id: string, data: UpdateServerData): boolean {
  const result = db
    .query(
      `UPDATE servers
         SET name = @name,
             manifest = @manifest,
             updated_at = @updatedAt
       WHERE id = @id`,
    )
    .run({
      '@id': id,
      '@name': data.name,
      '@manifest': data.manifest,
      '@updatedAt': data.updatedAt,
    });
  return result.changes > 0;
}

export function deleteServer(db: Database, id: string): boolean {
  const result = db.query('DELETE FROM servers WHERE id = ?').run(id);
  return result.changes > 0;
}
