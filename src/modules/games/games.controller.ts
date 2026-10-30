import type { Request, Response } from 'express';
import { db } from '../../db/client';
import { games } from '../../db/schema';
import { eq, and, like, sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { NotFoundError } from '../../shared/errors';
import { GameResource } from './games.resource';
import { parsePagination } from '../../shared/utils/pagination';
import { UPLOAD_BASE_URL } from '../../middleware/upload';
import type { CreateGameInput, UpdateGameInput, ListGamesQuery } from './games.validation';

/** Upload one or more game image files. Returns field→url map. */
export async function uploadImages(req: Request, res: Response) {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  if (!files || Object.keys(files).length === 0) {
    throw new NotFoundError('No files uploaded');
  }

  const urls: Record<string, string | string[]> = {};
  for (const [field, fileList] of Object.entries(files)) {
    const paths = fileList.map((f) => `${UPLOAD_BASE_URL}/${f.filename}`);
    urls[field] = paths.length === 1 ? paths[0] : paths;
  }

  res.status(201);
  return urls;
}

export async function listGames(req: Request) {
  const query = req.query as unknown as ListGamesQuery;
  const { page, perPage, offset } = parsePagination(query);

  const conditions = [];
  if (query.search) conditions.push(like(games.name, `%${query.search}%`));
  if (query.type) conditions.push(eq(games.type, query.type));
  if (query.status) conditions.push(eq(games.status, query.status));

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, [{ total }]] = await Promise.all([
    db.select().from(games).where(whereClause).orderBy(games.createdAt).limit(perPage).offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(games).where(whereClause),
  ]);

  return {
    items: GameResource.collection(rows),
    meta: {
      page,
      perPage,
      total: Number(total),
      totalPages: Math.ceil(Number(total) / perPage),
    },
  };
}

export async function getGame(req: Request) {
  const [game] = await db.select().from(games).where(eq(games.id, req.params.id)).limit(1);
  if (!game) throw new NotFoundError('Game not found');
  return GameResource.make(game);
}

export async function createGame(req: Request) {
  const input = req.body as CreateGameInput;
  const id = crypto.randomUUID();

  await db.insert(games).values({
    id,
    name: input.name,
    description: input.description ?? null,
    icon: input.icon ?? null,
    logo: input.logo ?? null,
    headerImage: input.headerImage ?? null,
    imageCard: input.imageCard ?? null,
    heroImage: input.heroImage ?? null,
    type: input.type,
    status: input.status ?? 'Draft',
    needsKey: input.needsKey ?? false,
    executable: input.executable ?? null,
    executables: input.executables ?? null,
  });

  const [game] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  return GameResource.make(game!);
}

export async function updateGame(req: Request) {
  const input = req.body as UpdateGameInput;

  const [existing] = await db.select().from(games).where(eq(games.id, req.params.id)).limit(1);
  if (!existing) throw new NotFoundError('Game not found');

  await db.update(games).set(input).where(eq(games.id, req.params.id));

  const [game] = await db.select().from(games).where(eq(games.id, req.params.id)).limit(1);
  return GameResource.make(game!);
}

export async function deleteGame(req: Request) {
  const [existing] = await db.select().from(games).where(eq(games.id, req.params.id)).limit(1);
  if (!existing) throw new NotFoundError('Game not found');

  await db.delete(games).where(eq(games.id, req.params.id));
}
