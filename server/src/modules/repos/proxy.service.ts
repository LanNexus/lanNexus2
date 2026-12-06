import { env } from '../../config';
import type { Game, Repo } from '../../db/schema';
import { AppError, BadRequestError, BadGatewayError, ConflictError, NotFoundError } from '../../shared/errors';
import { withPreparedGameExport } from '../games/games.export';
import { zipPlanBytes } from '@/shared/utils/zip-export';
import { uploadZip, type UploadProgressOptions } from './multipart-upload';
import type { TransferLease } from '@/shared/utils/transfer-admission';
import { publicationRequest, type PublicationTarget } from './publication';
import {
  normalizeBaseUrl,
  readJsonWithLimit,
  rewriteRemoteImageUrls,
  safeFetch,
} from './importer/remote-fetch';

const UPLOAD_RESPONSE_MAX_BYTES = 10_000_000;

export function requireToken(repo: Repo): string {
  if (!repo.authToken) {
    throw new BadRequestError('Repository has no auth token configured');
  }
  return repo.authToken;
}

export function authHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

/** Map a rejected token to a client-actionable error, never echoing upstream. */
export function rejectToken(): never {
  throw new BadRequestError('Repository rejected the auth token');
}

/**
 * Export a local game and upload it to the repository. Returns the remote game
 * detail with image URLs rewritten to the local proxy.
 */
export async function uploadLocalGameToRepo(
  repo: Repo,
  game: Game,
  signal?: AbortSignal,
  options: UploadProgressOptions & { lease?: TransferLease; target?: PublicationTarget } = {},
): Promise<Record<string, unknown>> {
  const token = requireToken(repo);
  const baseUrl = normalizeBaseUrl(repo.baseUrl);
  const request = publicationRequest(baseUrl, 'games', token, options.target);

  const response = await withPreparedGameExport(game, (plan, cancel) => {
    zipPlanBytes(plan);
    return uploadZip(request.url, plan, request.headers, cancel, true, options);
  }, signal, options.lease, { omitStatus: true, manifestId: options.target?.itemId }).catch((err) => {
    // Preserve intentional blocks (SSRF, cross-origin redirects) so admins get
    // the real reason; only network failures are "unreachable".
    if (err instanceof AppError) throw err;
    throw new BadGatewayError('Repository is unreachable');
  });
  options.onPhase?.('finalizing');

  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    rejectToken();
  }
  if (response.status === 409) {
    await response.body?.cancel().catch(() => {});
    throw new ConflictError('Repository upload conflicts with the current version');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new BadGatewayError(`Repository returned ${response.status} for the upload`);
  }

  const data = (await readJsonWithLimit(response, UPLOAD_RESPONSE_MAX_BYTES).catch(() => {
    throw new BadGatewayError('Repository returned an invalid upload response');
  })) as Record<string, unknown>;

  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    typeof data.id !== 'string' ||
    data.id !== (options.target?.itemId ?? game.id) ||
    typeof data.name !== 'string'
  ) {
    throw new BadGatewayError('Repository returned an invalid upload response');
  }

  return rewriteRemoteImageUrls(data, repo.id, env.API_PREFIX);
}

/** Remove a game from the repository. */
export async function removeRemoteGame(repo: Repo, remoteGameId: string): Promise<void> {
  const token = requireToken(repo);
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  const response = await safeFetch(`${baseUrl}/games/${remoteGameId}`, {
    method: 'DELETE',
    headers: authHeaders(token),
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
  }).catch((err) => {
    if (err instanceof BadRequestError) throw err;
    throw new BadGatewayError('Repository is unreachable');
  });

  if (response.status === 401 || response.status === 403) {
    rejectToken();
  }
  if (response.status === 404) {
    throw new NotFoundError('Game not found in repository');
  }
  if (!response.ok) {
    throw new BadGatewayError(`Repository returned ${response.status} for the delete`);
  }
}
