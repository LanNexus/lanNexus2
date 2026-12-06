import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client';
import { repos } from '../../db/schema';
import { BadRequestError, BadGatewayError, NotFoundError } from '../../shared/errors';
import { env } from '../../config';
import { loadServerForExport } from '../servers/servers.export';
import { parseServerId } from '../servers/parse-id';
import { removeRemoteServer, uploadLocalServerToRepo } from './servers.proxy';
import { importServerFromRepo } from './importer/servers.importer';
import { withTransferCancellation } from '@/shared/utils/transfer-cancellation';
import { reserveRepoUpload } from '@/modules/repos/upload-reservations';
import { normalizeBaseUrl, readJsonWithLimit, safeFetch } from './importer/remote-fetch';
import type { ListRemoteServersQuery, UploadRepoServerInput } from './repos.servers.validation';

const LIST_MAX_BYTES = 10_000_000;

async function findRepoOrFail(id: number) {
  const [repo] = await db.select().from(repos).where(eq(repos.id, id)).limit(1);
  if (!repo) throw new NotFoundError('Repository not found');
  return repo;
}

export async function listRemoteServers(req: Request) {
  const { id } = req.params as unknown as { id: number };
  const query = req.query as unknown as ListRemoteServersQuery;
  const repo = await findRepoOrFail(Number(id));
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  const params = new URLSearchParams();
  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.perPage !== undefined) params.set('perPage', String(query.perPage));
  if (query.search) params.set('search', query.search);
  if (query.gameId) params.set('gameId', query.gameId);
  const queryString = params.toString();

  const response = await safeFetch(
    `${baseUrl}/servers${queryString ? `?${queryString}` : ''}`,
    {
      timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
      denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
    },
  ).catch((err) => {
    // Preserve intentional blocks (SSRF, cross-origin redirects) so admins get
    // the real reason; only network failures are "unreachable".
    if (err instanceof BadRequestError) throw err;
    throw new BadGatewayError('Repository is unreachable');
  });

  if (!response.ok) {
    throw new BadGatewayError(`Repository returned ${response.status} for the server list`);
  }

  const data = (await readJsonWithLimit(response, LIST_MAX_BYTES).catch(() => {
    throw new BadGatewayError('Repository returned an invalid server list');
  })) as { items?: unknown; meta?: unknown };

  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.items)) {
    throw new BadGatewayError('Repository returned an invalid server list');
  }

  const rawItems = data.items as unknown[];
  if (rawItems.some((item) => typeof item !== 'object' || item === null || Array.isArray(item))) {
    throw new BadGatewayError('Repository returned an invalid server list');
  }

  return { items: rawItems as Record<string, unknown>[], meta: data.meta ?? {} };
}

export async function getRemoteServer(req: Request) {
  const { id, serverId } = req.params as unknown as { id: number; serverId: string };
  const repo = await findRepoOrFail(Number(id));
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  const response = await safeFetch(`${baseUrl}/servers/${serverId}`, {
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
  }).catch((err) => {
    if (err instanceof BadRequestError) throw err;
    throw new BadGatewayError('Repository is unreachable');
  });

  if (response.status === 404) throw new NotFoundError('Server not found in repository');
  if (!response.ok) {
    throw new BadGatewayError(`Repository returned ${response.status} for the server detail`);
  }

  const data = (await readJsonWithLimit(response, LIST_MAX_BYTES).catch(() => {
    throw new BadGatewayError('Repository returned an invalid server detail');
  })) as Record<string, unknown>;

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new BadGatewayError('Repository returned an invalid server detail');
  }

  return data;
}

/** Upload one of the local library's servers to a registered repository. */
export async function uploadRepoServer(req: Request, res: Response) {
  const { id } = req.params as unknown as { id: number };
  const { serverId, target } = req.body as UploadRepoServerInput;
  const repo = await findRepoOrFail(Number(id));

  const localId = parseServerId(serverId);
  const releaseReservation = reserveRepoUpload(repo.id, String(localId), 'server', target);
  try {
    const { server, game, configs, libraryFiles } = await loadServerForExport(localId);
    try {
      return await withTransferCancellation(req, res, signal => uploadLocalServerToRepo(repo, server, game, configs, signal, libraryFiles, { target }));
    } finally {
      await libraryFiles.release();
    }
  } finally {
    releaseReservation();
  }
}

/** Remove a server from a registered repository. */
export async function removeRepoServer(req: Request, res: Response) {
  const { id, serverId } = req.params as unknown as { id: number; serverId: string };
  const repo = await findRepoOrFail(Number(id));
  await removeRemoteServer(repo, serverId);
  res.status(204);
}

export async function importRepoServer(req: Request, res: Response) {
  const { id, serverId } = req.params as unknown as { id: number; serverId: string };
  return withTransferCancellation(req, res, signal => importServerFromRepo(Number(id), serverId, signal));
}
