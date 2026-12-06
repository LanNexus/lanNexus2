import type { Request, Response } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/client';
import { games, repos } from '../../db/schema';
import { BadGatewayError, ConflictError, NotFoundError } from '../../shared/errors';
import { env } from '../../config';
import { parsePagination } from '../../shared/utils/pagination';
import { isUniqueConstraintError } from '../../db/errors';
import { like } from '../../shared/utils/like';
import { RepoResource } from './repos.resource';
import { removeRemoteGame, uploadLocalGameToRepo } from './proxy.service';
import { reserveRepoUpload } from '@/modules/repos/upload-reservations';
import {
  checkRepoHealth,
  mimeTypeFor,
  normalizeBaseUrl,
  readJsonWithLimit,
  rewriteRemoteImageUrls,
  safeFetch,
} from './importer/remote-fetch';
import { importGameFromRepo } from './importer/importer.service';
import { withTransferCancellation } from '@/shared/utils/transfer-cancellation';
import { readImageWithLimit } from './image-response';
import { AGGREGATE_MAX_TOTAL_GAMES, fetchAllRemoteGames } from './remote-aggregate';
import type {
  CreateRepoInput,
  ListAllRemoteGamesQuery,
  ListRemoteGamesQuery,
  ListReposQuery,
  UpdateRepoInput,
  UploadRepoGameInput,
} from './repos.validation';

const LIST_MAX_BYTES = 10_000_000;
const IMAGE_MAX_BYTES = 25_000_000;

async function findRepoOrFail(id: number) {
  const [repo] = await db.select().from(repos).where(eq(repos.id, id)).limit(1);
  if (!repo) throw new NotFoundError('Repository not found');
  return repo;
}

/**
 * Sort aggregated remote games by name (case-insensitive), then by repo and id
 * so the order is deterministic across requests.
 */
function sortAggregatedGames(items: Record<string, unknown>[]): Record<string, unknown>[] {
  return [...items].sort((a, b) => {
    const nameA = String(a.name ?? '').toLowerCase();
    const nameB = String(b.name ?? '').toLowerCase();
    if (nameA !== nameB) return nameA.localeCompare(nameB);
    const repoA = Number(a.repoId ?? 0);
    const repoB = Number(b.repoId ?? 0);
    if (repoA !== repoB) return repoA - repoB;
    return String(a.id ?? '').localeCompare(String(b.id ?? ''));
  });
}

export async function listRepos(req: Request) {
  const query = req.query as unknown as ListReposQuery;
  const { page, perPage, offset } = parsePagination(query);

  const conditions = [];
  if (query.search) conditions.push(like(repos.name, query.search));
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, countResult] = await Promise.all([
    db.select().from(repos).where(whereClause).orderBy(repos.createdAt).limit(perPage).offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(repos).where(whereClause),
  ]);

  const total = countResult[0]?.total ?? 0;

  return {
    items: RepoResource.collection(rows),
    meta: {
      page,
      perPage,
      total: Number(total),
      totalPages: Math.ceil(Number(total) / perPage),
    },
  };
}

export async function getRepo(req: Request) {
  const { id } = req.params as unknown as { id: number };
  const repo = await findRepoOrFail(Number(id));
  return RepoResource.make(repo);
}

export async function createRepo(req: Request) {
  const input = req.body as CreateRepoInput;
  try {
    const [repo] = await db.insert(repos)
      .values({ name: input.name, baseUrl: input.baseUrl, authToken: input.authToken ?? null })
      .returning();
    return RepoResource.make(repo!);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new ConflictError('A repository with that base URL already exists');
    }
    throw err;
  }
}

export async function updateRepo(req: Request) {
  const { id } = req.params as unknown as { id: number };
  const input = req.body as UpdateRepoInput;
  await findRepoOrFail(Number(id));

  // Build the update conditionally: Drizzle throws "No values to set" for an
  // empty object, which would surface as a 500 instead of a no-op.
  // authToken uses undefined = keep, null = clear, string = replace.
  const updates: { name?: string; baseUrl?: string; authToken?: string | null } = {};
  if (input.name !== undefined) updates.name = input.name;
  if (input.baseUrl !== undefined) updates.baseUrl = input.baseUrl;
  if (input.authToken !== undefined) updates.authToken = input.authToken;

  if (Object.keys(updates).length > 0) {
    try {
      await db.update(repos).set(updates).where(eq(repos.id, Number(id)));
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new ConflictError('A repository with that base URL already exists');
      }
      throw err;
    }
  }

  const [repo] = await db.select().from(repos).where(eq(repos.id, Number(id))).limit(1);
  return RepoResource.make(repo!);
}

export async function deleteRepo(req: Request, res: Response) {
  const { id } = req.params as unknown as { id: number };
  await findRepoOrFail(Number(id));
  await db.delete(repos).where(eq(repos.id, Number(id)));
  res.status(204);
}

export async function checkRepo(req: Request) {
  const { id } = req.params as unknown as { id: number };
  const repo = await findRepoOrFail(Number(id));
  return checkRepoHealth(normalizeBaseUrl(repo.baseUrl), {
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
  });
}

export async function listRemoteGames(req: Request) {
  const { id } = req.params as unknown as { id: number };
  const query = req.query as unknown as ListRemoteGamesQuery;
  const repo = await findRepoOrFail(Number(id));
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  const params = new URLSearchParams();
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.perPage !== undefined) params.set('perPage', String(query.perPage));
  if (query.search) params.set('search', query.search);
  if (query.type) params.set('type', query.type);
  if (query.status) params.set('status', query.status);
  const queryString = params.toString();

  const response = await safeFetch(`${baseUrl}/games${queryString ? `?${queryString}` : ''}`, {
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
  }).catch(() => {
    throw new BadGatewayError('Repository is unreachable');
  });

  if (!response.ok) {
    throw new BadGatewayError(`Repository returned ${response.status} for the game list`);
  }

  const data = (await readJsonWithLimit(response, LIST_MAX_BYTES).catch(() => {
    throw new BadGatewayError('Repository returned an invalid game list');
  })) as { items?: unknown; meta?: unknown };

  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.items)) {
    throw new BadGatewayError('Repository returned an invalid game list');
  }

  const rawItems = data.items as unknown[];
  if (rawItems.some((item) => typeof item !== 'object' || item === null || Array.isArray(item))) {
    throw new BadGatewayError('Repository returned an invalid game list');
  }

  const items = (rawItems as Record<string, unknown>[]).map((item) =>
    rewriteRemoteImageUrls(item, repo.id, env.API_PREFIX),
  );

  return { items, meta: data.meta ?? {} };
}

/**
 * Aggregated, paginated list of every game from every registered repository.
 * Repositories that cannot be reached are reported in `repos` with `ok: false`;
 * any games they returned before failing are still included.
 */
export async function listAllRemoteGames(req: Request) {
  const query = req.query as unknown as ListAllRemoteGamesQuery;
  const { page, perPage, offset } = parsePagination(query);

  const repoRows = await db.select().from(repos).orderBy(repos.name);

  if (repoRows.length === 0) {
    return {
      items: [],
      meta: { page, perPage, total: 0, totalPages: 0 },
      repos: [],
      truncated: false,
    };
  }

  const { items, statuses, truncated } = await fetchAllRemoteGames(repoRows, {
    search: query.search,
    type: query.type,
    status: query.status,
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
    apiPrefix: env.API_PREFIX,
  });

  const sorted = sortAggregatedGames(items);
  // The shared budget already bounds `items`, so this slice is defensive only.
  const capped = sorted.slice(0, AGGREGATE_MAX_TOTAL_GAMES);

  return {
    items: capped.slice(offset, offset + perPage),
    meta: {
      page,
      perPage,
      total: capped.length,
      totalPages: Math.ceil(capped.length / perPage),
    },
    repos: statuses,
    truncated: truncated || sorted.length > capped.length,
  };
}

export async function getRemoteGame(req: Request) {
  const { id, gameId } = req.params as unknown as { id: number; gameId: string };
  const repo = await findRepoOrFail(Number(id));
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  const response = await safeFetch(`${baseUrl}/games/${gameId}`, {
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
  }).catch(() => {
    throw new BadGatewayError('Repository is unreachable');
  });

  if (response.status === 404) throw new NotFoundError('Game not found in repository');
  if (!response.ok) {
    throw new BadGatewayError(`Repository returned ${response.status} for the game detail`);
  }

  const data = (await readJsonWithLimit(response, LIST_MAX_BYTES).catch(() => {
    throw new BadGatewayError('Repository returned an invalid game detail');
  })) as Record<string, unknown>;

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new BadGatewayError('Repository returned an invalid game detail');
  }

  return rewriteRemoteImageUrls(data, repo.id, env.API_PREFIX);
}

export async function proxyRemoteImage(req: Request, res: Response) {
  const { id, gameId, file } = req.params as unknown as {
    id: number;
    gameId: string;
    file: string;
  };
  const repo = await findRepoOrFail(Number(id));
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  const response = await safeFetch(`${baseUrl}/games/${gameId}/images/${file}`, {
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
  }).catch(() => {
    throw new BadGatewayError('Repository is unreachable');
  });

  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    throw new NotFoundError('Image not found');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new BadGatewayError(`Repository returned ${response.status} for the image`);
  }

  const buffer = await readImageWithLimit(response, IMAGE_MAX_BYTES);

  res.setHeader('Content-Type', mimeTypeFor(file));
  res.setHeader('Content-Length', String(buffer.byteLength));
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(buffer);
}

export async function importRepoGame(req: Request, res: Response) {
  const { id, gameId } = req.params as unknown as { id: number; gameId: string };
  return withTransferCancellation(req, res, signal => importGameFromRepo(Number(id), gameId, signal));
}

/** Upload one of the local library's games to a registered repository. */
export async function uploadRepoGame(req: Request, res: Response) {
  const { id } = req.params as unknown as { id: number };
  const { gameId, target } = req.body as UploadRepoGameInput;
  const repo = await findRepoOrFail(Number(id));

  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  if (!game) throw new NotFoundError('Game not found');

  const releaseReservation = reserveRepoUpload(repo.id, game.id, 'game', target);
  try {
    return await withTransferCancellation(req, res, signal => uploadLocalGameToRepo(repo, game, signal, { target }));
  } finally {
    releaseReservation();
  }
}

/** Remove a game from a registered repository. */
export async function removeRepoGame(req: Request, res: Response) {
  const { id, gameId } = req.params as unknown as { id: number; gameId: string };
  const repo = await findRepoOrFail(Number(id));
  await removeRemoteGame(repo, gameId);
  res.status(204);
}
