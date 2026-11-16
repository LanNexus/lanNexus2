import path from 'node:path';
import { stat } from 'node:fs/promises';
import { APP_ROOT, env } from '../../config';
import type { Game, Repo } from '../../db/schema';
import { AppError, BadRequestError, BadGatewayError, NotFoundError } from '../../shared/errors';
import { exportGame, GAME_FILE_FIELDS, resolveUploadPath } from '../games/games.export';
import { uploadZip } from './multipart-upload';
import {
  normalizeBaseUrl,
  readJsonWithLimit,
  rewriteRemoteImageUrls,
  safeFetch,
} from './importer/remote-fetch';

const UPLOAD_RESPONSE_MAX_BYTES = 10_000_000;
const UPLOADS_DIR = path.join(APP_ROOT, 'public', 'uploads');

/**
 * Fail fast on known oversized exports before staging them to disk.
 */
async function sumGameFileBytes(game: Game): Promise<number> {
  let total = 0;
  for (const [key, value] of Object.entries(game)) {
    if (!GAME_FILE_FIELDS.has(key) || typeof value !== 'string') continue;
    const filePath = resolveUploadPath(value, UPLOADS_DIR);
    if (!filePath) continue;
    try {
      total += (await stat(filePath)).size;
    } catch {
      // Missing files are skipped by exportGame; ignore them here too.
    }
  }
  return total;
}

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
): Promise<Record<string, unknown>> {
  const token = requireToken(repo);
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  const totalBytes = await sumGameFileBytes(game);
  if (totalBytes > env.REPO_UPLOAD_MAX_BYTES) {
    throw new BadRequestError(
      `Game files total ${totalBytes} bytes, which exceeds the upload limit of ${env.REPO_UPLOAD_MAX_BYTES} bytes`,
    );
  }

  const response = await uploadZip(`${baseUrl}/games`, exportGame(game, { uploadsDir: UPLOADS_DIR }), authHeaders(token), signal).catch((err) => {
    // Preserve intentional blocks (SSRF, cross-origin redirects) so admins get
    // the real reason; only network failures are "unreachable".
    if (err instanceof AppError) throw err;
    throw new BadGatewayError('Repository is unreachable');
  });

  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    rejectToken();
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
    data.id.length === 0 ||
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
