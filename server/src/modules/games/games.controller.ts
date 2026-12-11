import type { Request, Response } from 'express';
import { db } from '../../db/client';
import { games, serverConfigs, servers } from '../../db/schema';
import { eq, and, sql, inArray, isNull } from 'drizzle-orm';
import { like } from '../../shared/utils/like';
import crypto from 'node:crypto';
import { NotFoundError, ConflictError, BadRequestError } from '../../shared/errors';
import fs from 'node:fs';
import { cleanupUnusedUploads, GAME_FILE_FIELDS } from '@/shared/utils/upload-cleanup';
import { GameResource } from './games.resource';
import { localizeArtwork, removeArtwork } from './artwork-storage';
import { assertGameVisible, gameVisibilityCondition } from '@/modules/games/games.access';
import { parsePagination } from '../../shared/utils/pagination';
import { broadcast } from '../../ws';
import { UPLOAD_BASE_URL, UPLOAD_ARCHIVE_BASE_URL } from '../../middleware/upload';
import { withPreparedGameExport } from './games.export';
import { sendZip } from '@/shared/utils/zip-export';
import { ServerResource } from '../servers/servers.resource';
import { assertServerPortsAvailable } from '@/modules/servers/servers.ports';
import { env } from '../../config';
import { queryGameServer } from '../query/gamedig.service';
import { GameStatusResource } from '../query/query.resource';
import type { GameStatusQueryInput } from '../query/query.validation';
import {
  searchFinder,
  searchSteamGridDbByName,
  searchSteamStoreByName,
  getFinderDetails as finderGetDetailsService,
  getFinderAssets as finderGetAssetsService,
  getFinderIcon as finderGetIconService,
  importGame,
} from './finder/finder.service';
import type {
  CreateGameInput,
  UpdateGameInput,
  ListGamesQuery,
  SearchImportQuery,
  GetAssetsQuery,
  ImportGameInput,
} from './games.validation';

/** Upload one or more game image files. Returns field→url map. */
export async function uploadImages(req: Request, res: Response) {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  if (!files || Object.keys(files).length === 0) {
    throw new NotFoundError('No files uploaded');
  }

  const urls: Record<string, string | string[]> = {};
  for (const [field, fileList] of Object.entries(files)) {
    const paths = fileList.map((f) => `${UPLOAD_BASE_URL}/${f.filename}`);
    urls[field] = paths.length === 1 ? (paths[0] ?? '') : paths;
  }

  res.status(201);
  return urls;
}

/** Upload a zip archive for a game. Returns the archive URL. */
export async function uploadGameArchive(req: Request, res: Response) {
  const file = req.file;
  if (!file) {
    throw new BadRequestError('No archive file uploaded');
  }

  // Verify magic bytes (PK\x03\x04) to ensure this is actually a ZIP file
  const fd = fs.openSync(file.path, 'r');
  const header = Buffer.alloc(4);
  fs.readSync(fd, header, 0, 4, 0);
  fs.closeSync(fd);

  if (header[0] !== 0x50 || header[1] !== 0x4b || header[2] !== 0x03 || header[3] !== 0x04) {
    // Not a real ZIP — remove the uploaded file and reject
    fs.unlinkSync(file.path);
    throw new BadRequestError('Invalid file: not a valid ZIP archive');
  }

  const url = `${UPLOAD_ARCHIVE_BASE_URL}/${file.filename}`;
  res.status(201);
  return { archive: url };
}

export async function listGames(req: Request) {
  const query = req.query as unknown as ListGamesQuery;
  const { page, perPage, offset } = parsePagination(query);

  const conditions = [gameVisibilityCondition(req)];
  if (query.search) conditions.push(like(games.name, query.search));
  if (query.type) conditions.push(eq(games.type, query.type));
  if (query.status) conditions.push(eq(games.status, query.status));

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, countResult] = await Promise.all([
    db.select().from(games).where(whereClause).orderBy(games.createdAt).limit(perPage).offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(games).where(whereClause),
  ]);

  const total = countResult[0]?.total ?? 0;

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
  const id = String(req.params.id);
  const [game] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  assertGameVisible(req, game);
  return GameResource.make(game);
}

export async function takeOverGame(req: Request, res: Response) {
  const id = String(req.params.id);
  const [game] = await db.update(games).set({
    sourceRepoId: null,
    sourceGameId: null,
    sourceRepoGeneration: null,
    sourceRevision: null,
    sourceRevisionDigest: null,
  }).where(eq(games.id, id)).returning();
  if (!game) throw new NotFoundError('Game not found');
  const resource = GameResource.make(game);
  broadcast({ type: 'game:updated', payload: resource as never });
  res.status(200);
  return resource;
}

export async function getGameStatus(req: Request) {
  const id = String(req.params.id);
  const query = req.query as unknown as GameStatusQueryInput;

  const [game] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  assertGameVisible(req, game);
  if (!game.gamedigType) {
    throw new BadRequestError('This game has no gamedig type configured');
  }

  const status = await queryGameServer({
    type: game.gamedigType,
    host: query.host,
    port: query.port ?? game.queryPort ?? undefined,
    socketTimeout: query.socketTimeout,
    attemptTimeout: query.attemptTimeout,
    maxRetries: query.maxRetries,
  });

  return GameStatusResource.make(status);
}

export async function exportGameController(req: Request, res: Response) {
  const id = String(req.params.id);
  const [game] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  assertGameVisible(req, game);

  const cancel = new AbortController();
  const onClose = () => cancel.abort();
  res.once('close', onClose);
  try {
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(env.HTTP_TRANSFER_TIMEOUT_MS)]);
    await withPreparedGameExport(game, (plan, signal) => sendZip(plan, res, true, signal), signal);
  } finally {
    res.off('close', onClose);
  }
}

export async function createGame(req: Request) {
  const localized = await localizeArtwork(req.body as CreateGameInput);
  const input = localized.values;
  const id = crypto.randomUUID();

  try {
  await db.insert(games).values({
    id,
    steamGridDbId: input.steamGridDbId ?? null,
    steamAppId: input.steamAppId ?? null,
    rawgId: input.rawgId ?? null,
    igdbId: input.igdbId ?? null,
    name: input.name,
    description: input.description ?? null,
    icon: input.icon ?? null,
    logo: input.logo ?? null,
    headerImage: input.headerImage ?? null,
    imageCard: input.imageCard ?? null,
    heroImage: input.heroImage ?? null,
    type: input.type,
    platform: input.platform ?? 'archive',
    status: input.status ?? 'Draft',
    needsKey: input.needsKey ?? false,
    executable: input.executable ?? null,
    executables: input.executables ?? null,
    gamedigType: input.gamedigType ?? null,
    queryPort: input.queryPort ?? null,
    install: input.install ?? null,
    uninstall: input.uninstall ?? null,
    prePlay: input.prePlay ?? null,
    play: input.play ?? null,
    join: input.join ?? null,
    stop: input.stop ?? null,
    query: input.query ?? null,
    archive: input.archive ?? null,
    installBlockly: input.installBlockly ?? null,
    uninstallBlockly: input.uninstallBlockly ?? null,
    prePlayBlockly: input.prePlayBlockly ?? null,
    playBlockly: input.playBlockly ?? null,
    joinBlockly: input.joinBlockly ?? null,
    stopBlockly: input.stopBlockly ?? null,
    queryBlockly: input.queryBlockly ?? null,
  });
  } catch (error) {
    await removeArtwork(localized.files);
    throw error;
  }

  const [game] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  const resource = GameResource.make(game!);
  broadcast({ type: 'game:created', payload: resource as never });
  return resource;
}

export async function updateGame(req: Request) {
  const id = String(req.params.id);
  const [existing] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Game not found');

  const localized = await localizeArtwork(req.body as UpdateGameInput);
  const input = localized.values;
  const { name: inputName, ...rest } = input;
  const updates: Partial<typeof games.$inferInsert> = { ...rest };
  if (inputName !== undefined) updates.name = inputName;

  let previous: typeof existing;
  try {
    previous = db.transaction((tx) => {
      const current = tx.select().from(games).where(eq(games.id, id)).get();
      if (!current) throw new NotFoundError('Game not found');
      tx.update(games).set(updates).where(eq(games.id, id)).run();
      if (updates.queryPort !== undefined && updates.queryPort !== current.queryPort) {
        tx.update(servers).set({ queryPort: updates.queryPort }).where(and(
          eq(servers.gameId, id),
          current.queryPort == null ? isNull(servers.queryPort) : eq(servers.queryPort, current.queryPort),
        )).run();
        const assigned = tx.select().from(servers).where(eq(servers.gameId, id)).all();
        for (const server of assigned) assertServerPortsAvailable(tx, server, updates.queryPort ?? null);
      }
      if (updates.name && updates.name !== current.name) {
        tx.update(servers).set({ name: `${updates.name} Server` })
          .where(and(eq(servers.gameId, id), eq(servers.nameAuto, true))).run();
      }
      if (updates.gamedigType !== undefined && updates.gamedigType !== current.gamedigType) {
        tx.update(servers).set({ gamedigType: updates.gamedigType }).where(and(
          eq(servers.gameId, id),
          current.gamedigType == null ? isNull(servers.gamedigType) : eq(servers.gamedigType, current.gamedigType),
        )).run();
      }
      return current;
    });
  } catch (error) {
    await removeArtwork(localized.files);
    throw error;
  }

  cleanupUnusedUploads(GAME_FILE_FIELDS
    .filter((field) => input[field] !== undefined && input[field] !== previous[field])
    .map((field) => previous[field]));

  // Push the propagated server changes to connected clients.
  if (
    (updates.name && updates.name !== previous.name) ||
    (updates.gamedigType !== undefined && updates.gamedigType !== previous.gamedigType) ||
    (updates.queryPort !== undefined && updates.queryPort !== previous.queryPort)
  ) {
    const updatedServers = await db.select().from(servers).where(eq(servers.gameId, id));
    for (const row of updatedServers) {
      broadcast({ type: 'server:updated', payload: ServerResource.make(row) as never });
    }
  }

  const [game] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  const resource = GameResource.make(game!);
  broadcast({ type: 'game:updated', payload: resource as never });
  return resource;
}

export async function deleteGame(req: Request) {
  const id = String(req.params.id);
  const [existing] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Game not found');

  // Capture server files before the cascade removes their rows.
  const gameServers = await db.select().from(servers).where(eq(servers.gameId, id));
  const serverIds = gameServers.map((server) => server.id);
  const configRows =
    serverIds.length > 0
      ? await db.select().from(serverConfigs).where(inArray(serverConfigs.serverId, serverIds))
      : [];

  await db.delete(games).where(eq(games.id, id));
  broadcast({ type: 'game:deleted', payload: { id } });

  cleanupUnusedUploads([
    ...GAME_FILE_FIELDS.map((field) => existing[field]),
    ...gameServers.map((server) => server.archive),
    ...configRows.map((config) => config.url),
  ]);
}

// ── Game finder integration ────────────────────────────────────────────────

export async function searchFinderGames(req: Request) {
  const query = req.query as unknown as SearchImportQuery;
  return searchFinder(query);
}

export async function searchSteamGridDb(req: Request) {
  const query = req.query as unknown as SearchImportQuery;
  return searchSteamGridDbByName(query);
}

export async function searchSteamStore(req: Request) {
  const query = req.query as unknown as SearchImportQuery;
  return searchSteamStoreByName(query);
}

/** Get details from a specific provider (rawg or igdb). */
export async function getFinderDetailsByProvider(req: Request) {
  const provider = String(req.params.provider) as Parameters<typeof finderGetDetailsService>[0];
  const externalId = String(req.params.externalId);
  return finderGetDetailsService(provider, externalId);
}

/** Backward-compatible RAWG-only details route. */
export async function getFinderDetails(req: Request) {
  const externalId = String(req.params.externalId);
  return finderGetDetailsService('rawg', externalId);
}

export async function getFinderIcon(req: Request) {
  const gameId = String(req.params.gameId);
  return finderGetIconService(gameId);
}

export async function getFinderAssets(req: Request) {
  const query = req.query as unknown as GetAssetsQuery;
  return finderGetAssetsService(query.gameId);
}

export async function importGameFromFinder(req: Request) {
  const input = req.body as ImportGameInput;
  try {
    return await importGame(input);
  } catch (err: any) {
    if (err.message?.includes('already been imported')) {
      throw new ConflictError(err.message);
    }
    throw err;
  }
}
