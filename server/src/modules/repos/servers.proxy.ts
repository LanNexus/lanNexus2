import { env } from '../../config';
import type { Repo, Server, ServerConfig } from '../../db/schema';
import { AppError, BadRequestError, BadGatewayError, ConflictError, NotFoundError } from '../../shared/errors';
import { exportServer } from '../servers/servers.export';
import { prepareLibraryFiles, type PreparedLibraryFiles } from '@/modules/library-files/library-files.bundle';
import { zipPlanBytes } from '@/shared/utils/zip-export';
import { authHeaders, rejectToken, requireToken } from './proxy.service';
import { normalizeBaseUrl, readJsonWithLimit, safeFetch } from './importer/remote-fetch';
import { uploadZip, type UploadProgressOptions } from './multipart-upload';
import { assertTransferLease, type TransferLease } from '@/shared/utils/transfer-admission';
import { publicationRequest, type PublicationTarget } from './publication';

const UPLOAD_RESPONSE_MAX_BYTES = 10_000_000;

/**
 * Export a local server and upload it to the repository. Returns the remote
 * server detail.
 */
export async function uploadLocalServerToRepo(
  repo: Repo,
  server: Server,
  game: { id: string; name: string } | undefined,
  configs: ServerConfig[],
  signal?: AbortSignal,
  libraryFiles?: PreparedLibraryFiles,
  options: UploadProgressOptions & { lease?: TransferLease; target?: PublicationTarget } = {},
): Promise<Record<string, unknown>> {
  const token = requireToken(repo);
  const baseUrl = normalizeBaseUrl(repo.baseUrl);
  const request = publicationRequest(baseUrl, 'servers', token, options.target);

  const ownedLibraryFiles = libraryFiles ? undefined : await prepareLibraryFiles('server', server.id);
  let response: Response;
  try {
    const plan = exportServer(server, game, configs, libraryFiles ?? ownedLibraryFiles, { omitStatus: true, manifestId: options.target?.itemId });
    zipPlanBytes(plan);
    if (options.lease) assertTransferLease(options.lease);
    response = await uploadZip(request.url, plan, request.headers, signal, !!options.lease, options).catch((err) => {
      // Preserve intentional blocks (SSRF, cross-origin redirects) so admins get
      // the real reason; only network failures are "unreachable".
      if (err instanceof AppError) throw err;
      throw new BadGatewayError('Repository is unreachable');
    });
  } finally {
    await ownedLibraryFiles?.release();
  }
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
    data.id.length === 0 ||
    (options.target !== undefined && data.id !== options.target.itemId) ||
    typeof data.name !== 'string'
  ) {
    throw new BadGatewayError('Repository returned an invalid upload response');
  }

  return data;
}

/** Remove a server from the repository. */
export async function removeRemoteServer(repo: Repo, remoteServerId: string): Promise<void> {
  const token = requireToken(repo);
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  const response = await safeFetch(`${baseUrl}/servers/${remoteServerId}`, {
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
    throw new NotFoundError('Server not found in repository');
  }
  if (!response.ok) {
    throw new BadGatewayError(`Repository returned ${response.status} for the delete`);
  }
}
