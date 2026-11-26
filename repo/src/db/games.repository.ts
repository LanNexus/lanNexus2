import type { Database } from 'bun:sqlite';
import type { GameRow } from './schema';

export interface GameFilters {
  search?: string;
  type?: string;
  status?: string;
}

export interface ListParams {
  filters: GameFilters;
  page: number;
  perPage: number;
}

export interface ListResult {
  rows: GameRow[];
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
function buildWhere(filters: GameFilters): WhereClause {
  const conditions: string[] = [];
  const params: QueryParams = {};

  if (filters.search) {
    conditions.push('(name LIKE @search OR description LIKE @search)');
    params['@search'] = `%${filters.search}%`;
  }
  if (filters.type) {
    conditions.push('type = @type');
    params['@type'] = filters.type;
  }
  if (filters.status) {
    conditions.push('status = @status');
    params['@status'] = filters.status;
  }

  return {
    clause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

export function listGames(db: Database, { filters, page, perPage }: ListParams): ListResult {
  const { clause, params } = buildWhere(filters);
  const totalRow = db.query(`SELECT COUNT(*) AS total FROM games ${clause}`).get(params) as
    | { total: number }
    | undefined;
  const rows = db
    .query(
      `SELECT * FROM games ${clause} ORDER BY name ASC, updated_at DESC LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, '@limit': perPage, '@offset': (page - 1) * perPage }) as GameRow[];

  return { rows, total: totalRow?.total ?? 0 };
}

export function getGameById(db: Database, id: string): GameRow | undefined {
  const row = db.query('SELECT * FROM games WHERE id = ?').get(id) as GameRow | null;
  return row ?? undefined;
}

export function getAllIds(db: Database): string[] {
  const rows = db.query('SELECT id FROM games').all() as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

export function countAll(db: Database): number {
  const row = db.query('SELECT COUNT(*) AS total FROM games').get() as { total: number } | undefined;
  return row?.total ?? 0;
}

/** Games in deterministic order for the admin home page (bounded). */
export function listAllGames(db: Database, limit = 1000): GameRow[] {
  return db
    .query('SELECT * FROM games ORDER BY name ASC, updated_at DESC, id ASC LIMIT ?')
    .all(limit) as GameRow[];
}

export interface UpsertGameInput {
  id: string;
  name: string;
  type: string;
  status: string;
  description: string | null;
  needsKey: boolean;
  icon: string | null;
  logo: string | null;
  headerImage: string | null;
  imageCard: string | null;
  heroImage: string | null;
  executable: string | null;
  executables: string | null;
  steamAppId: string | null;
  rawgId: string | null;
  steamGridDbId: string | null;
  manifest: string;
  sha256: string;
  size: number;
  updatedAt: string;
  createdAt: string;
  ingestedAt: string;
}

/**
 * Insert or update a game row keyed by id. created_at and ingested_at are only
 * written on insert so re-ingesting a game does not lose the original timestamp.
 */
export function upsertGame(db: Database, input: UpsertGameInput): void {
  db.query(
    `INSERT INTO games (
       id, name, type, status, description, needs_key, icon, logo, header_image, image_card, hero_image,
       executable, executables, steam_app_id, rawg_id, steam_grid_db_id, manifest, sha256, size,
       updated_at, created_at, ingested_at
     ) VALUES (
       @id, @name, @type, @status, @description, @needsKey, @icon, @logo, @headerImage, @imageCard, @heroImage,
       @executable, @executables, @steamAppId, @rawgId, @steamGridDbId, @manifest, @sha256, @size,
       @updatedAt, @createdAt, @ingestedAt
     )
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       type = excluded.type,
       status = excluded.status,
       description = excluded.description,
       needs_key = excluded.needs_key,
       icon = excluded.icon,
       logo = excluded.logo,
       header_image = excluded.header_image,
       image_card = excluded.image_card,
       hero_image = excluded.hero_image,
       executable = excluded.executable,
       executables = excluded.executables,
       steam_app_id = excluded.steam_app_id,
       rawg_id = excluded.rawg_id,
       steam_grid_db_id = excluded.steam_grid_db_id,
       manifest = excluded.manifest,
       sha256 = excluded.sha256,
       size = excluded.size,
       updated_at = excluded.updated_at
     `,
  ).run({
    '@id': input.id,
    '@name': input.name,
    '@type': input.type,
    '@status': input.status,
    '@description': input.description,
    '@needsKey': input.needsKey ? 1 : 0,
    '@icon': input.icon,
    '@logo': input.logo,
    '@headerImage': input.headerImage,
    '@imageCard': input.imageCard,
    '@heroImage': input.heroImage,
    '@executable': input.executable,
    '@executables': input.executables,
    '@steamAppId': input.steamAppId,
    '@rawgId': input.rawgId,
    '@steamGridDbId': input.steamGridDbId,
    '@manifest': input.manifest,
    '@sha256': input.sha256,
    '@size': input.size,
    '@updatedAt': input.updatedAt,
    '@createdAt': input.createdAt,
    '@ingestedAt': input.ingestedAt,
  });
}

export interface UpdateGameData {
  name: string;
  icon: string | null;
  manifest: string;
  updatedAt: string;
}

/**
 * Apply a manual metadata edit. Only the fields a user can change are written;
 * ingest-derived values (sha256, size, timestamps) stay untouched.
 */
export function updateGame(db: Database, id: string, data: UpdateGameData): boolean {
  const result = db
    .query(
      `UPDATE games
         SET name = @name,
             icon = @icon,
             manifest = @manifest,
             updated_at = @updatedAt
       WHERE id = @id`,
    )
    .run({
      '@id': id,
      '@name': data.name,
      '@icon': data.icon,
      '@manifest': data.manifest,
      '@updatedAt': data.updatedAt,
    });
  return result.changes > 0;
}

export function deleteGame(db: Database, id: string): boolean {
  const result = db.query('DELETE FROM games WHERE id = ?').run(id);
  return result.changes > 0;
}
