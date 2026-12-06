import type { Request, RequestHandler, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { gameLibraryFiles, games, repos, servers } from '@/db/schema';
import { env } from '@/config';
import { BadGatewayError, BadRequestError, ConflictError, NotFoundError } from '@/shared/errors';
import { parseServerId } from '@/modules/servers/parse-id';
import { normalizeBaseUrl, readJsonWithLimit, safeFetch } from './importer/remote-fetch';
import { isRepoTransportError, selectRepoRevision } from './importer/revision-selection';
import { repoGameParamsSchema } from './repos.validation';
import { repoServerParamsSchema } from './repos.servers.validation';
import { z } from 'zod';
import { withTransferCancellation } from '@/shared/utils/transfer-cancellation';
import { importGameFromRepo } from './importer/importer.service';
import { gameUpgradeToken } from './game-upgrade-token';

export const gameRepositoryUpgradeSchema = z.object({
  generation: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  localToken: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export const repositoryUpgradeNoStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};

async function checkRepositoryUpgrade(req: Request, _res: Response, kind: 'games' | 'servers') {
  const id = req.params.id as string;
  const item = kind === 'games'
    ? db.select().from(games).where(eq(games.id, id)).get()
    : db.select().from(servers).where(eq(servers.id, parseServerId(id))).get();
  if (!item) throw new NotFoundError(kind === 'games' ? 'Game not found' : 'Server not found');

  const localToken = kind === 'games' && 'sourceGameId' in item
    ? gameUpgradeToken(item, db.select({ id: gameLibraryFiles.libraryFileId }).from(gameLibraryFiles)
      .where(eq(gameLibraryFiles.gameId, item.id)).all().map(row => row.id))
    : undefined;
  const remoteId = kind === 'games' && 'sourceGameId' in item ? item.sourceGameId
    : 'sourceServerId' in item ? item.sourceServerId : null;
  const current = { generation: item.sourceRepoGeneration, revision: item.sourceRevision, digest: item.sourceRevisionDigest };
  const result = (status: string, latest: typeof current | null = null) => ({ status, current, latest, ...(localToken ? { localToken } : {}) });
  if (item.sourceRepoId == null || remoteId == null || current.generation == null || current.revision == null || current.digest == null) return result('not_tracked');
  const validSource = kind === 'games'
    ? repoGameParamsSchema.safeParse({ id: item.sourceRepoId, gameId: remoteId }).success
    : repoServerParamsSchema.safeParse({ id: item.sourceRepoId, serverId: remoteId }).success;
  if (!validSource || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(current.generation) ||
    !Number.isSafeInteger(current.revision) || current.revision <= 0 || !/^[a-f0-9]{64}$/.test(current.digest)) return result('unavailable');

  const repo = db.select().from(repos).where(eq(repos.id, item.sourceRepoId)).get();
  if (!repo) return result('unavailable');
  const signal = AbortSignal.timeout(env.REPO_HTTP_TIMEOUT_MS);
  const options = { timeoutMs: env.REPO_HTTP_TIMEOUT_MS, denyPrivate: env.REPO_SSRF_DENY_PRIVATE, signal };
  try {
    const itemUrl = `${normalizeBaseUrl(repo.baseUrl)}/${kind}/${encodeURIComponent(remoteId)}`;
    const revision = await selectRepoRevision(itemUrl, options);
    if (!revision) {
      const response = await safeFetch(`${itemUrl}/manifest`, options).catch(error => {
        if (isRepoTransportError(error)) throw new BadGatewayError('Repository is unreachable');
        throw error;
      });
      if (response.status === 404) {
        await response.body?.cancel().catch(() => {});
        return result('missing');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return result('unavailable');
      }
      const manifest = await readJsonWithLimit(response, 1_000_000).catch(error => {
        if (isRepoTransportError(error)) throw new BadGatewayError('Repository returned an invalid manifest');
        throw error;
      });
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return result('unavailable');
      const manifestId = (manifest as Record<string, unknown>).id;
      if ((typeof manifestId !== 'string' && typeof manifestId !== 'number') || String(manifestId) !== remoteId) return result('unavailable');
      return result('unsupported');
    }
    const latest = { generation: revision.generation, revision: revision.revision, digest: revision.sha256 };
    if (current.generation !== latest.generation) return result('recreated', latest);
    if (current.revision > latest.revision || (current.revision === latest.revision && current.digest !== latest.digest)) return result('unavailable', latest);
    return result(current.revision === latest.revision ? 'up_to_date' : 'update_available', latest);
  } catch (error) {
    if (error instanceof BadGatewayError || error instanceof BadRequestError || (signal.aborted && error === signal.reason)) return result('unavailable');
    throw error;
  }
}

export const getGameRepositoryUpgrade = (req: Request, res: Response) => checkRepositoryUpgrade(req, res, 'games');
export const getServerRepositoryUpgrade = (req: Request, res: Response) => checkRepositoryUpgrade(req, res, 'servers');

export async function upgradeGameRepository(req: Request, res: Response) {
  const input = req.body as z.infer<typeof gameRepositoryUpgradeSchema>;
  const game = db.select().from(games).where(eq(games.id, String(req.params.id))).get();
  if (!game) throw new NotFoundError('Game not found');
  const ids = db.select({ id: gameLibraryFiles.libraryFileId }).from(gameLibraryFiles)
    .where(eq(gameLibraryFiles.gameId, game.id)).all().map(row => row.id);
  if (gameUpgradeToken(game, ids) !== input.localToken || game.sourceRepoId === null || game.sourceGameId === null ||
      !repoGameParamsSchema.safeParse({ id: game.sourceRepoId, gameId: game.sourceGameId }).success ||
      game.sourceRepoGeneration !== input.generation || !Number.isSafeInteger(game.sourceRevision) ||
      game.sourceRevision === null || game.sourceRevision <= 0 || game.sourceRevision >= input.revision ||
      !game.sourceRevisionDigest || !/^[a-f0-9]{64}$/.test(game.sourceRevisionDigest)) {
    throw new ConflictError('Game is not tracked at the expected revision or has changed');
  }
  res.status(200);
  return withTransferCancellation(req, res, signal => importGameFromRepo(game.sourceRepoId!, game.sourceGameId!, signal, undefined,
    { ...input, gameId: game.id, currentRevision: game.sourceRevision!, currentDigest: game.sourceRevisionDigest! }));
}