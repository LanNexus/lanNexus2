import { stat } from 'node:fs/promises';
import { env } from '../../config';
import type { Repo, Server, ServerConfig } from '../../db/schema';
import { BadRequestError, BadGatewayError, NotFoundError } from '../../shared/errors';
import { exportServer } from '../servers/servers.export';
import { serverArchiveUrlToPath, serverConfigUrlToPath } from '../../middleware/upload';
import { authHeaders, rejectToken, requireToken } from './proxy.service';
import { normalizeBaseUrl, readJsonWithLimit, safeFetch } from './importer/remote-fetch';

const UPLOAD_RESPONSE_MAX_BYTES = 10_000_000;

/**
 * Sum the on-disk size of the server archive plus its config files.
 * exportServer buffers the whole export in memory, so this fails fast before
 * that happens.
 */
async function sumServerFileBytes(server: Server, configs: ServerConfig[]): Promise<number> {
  let total = 0;

  if (server.archive) {
    const filePath = serverArchiveUrlToPath(server.archive);
    if (filePath) {
      try {
        total += (await stat(filePath)).size;
      } catch {
        // Missing files are skipped by exportServer; ignore them here too.
      }
    }
  }

  for (const config of configs) {
    const filePath = serverConfigUrlToPath(config.url);
    if (filePath) {
      try {
        total += (await stat(filePath)).size;
        continue;
      } catch {
        // Fall through to the recorded size when the file cannot be stat-ed.
      }
    }
    // Fail closed: a missing file is still counted at its recorded size so a
    // stale row cannot smuggle an upload past the cap.
    if (typeof config.size === 'number') total += config.size;
  }

  return total;
}

/**
 * Export a local server and upload it to the repository. Returns the remote
 * server detail.
 */
export async function uploadLocalServerToRepo(
  repo: Repo,
  server: Server,
  game: { id: string; name: string } | undefined,
  configs: ServerConfig[],
): Promise<Record<string, unknown>> {
  const token = requireToken(repo);
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  const totalBytes = await sumServerFileBytes(server, configs);
  if (totalBytes > env.REPO_UPLOAD_MAX_BYTES) {
    throw new BadRequestError(
      `Server files total ${totalBytes} bytes, which exceeds the upload limit of ${env.REPO_UPLOAD_MAX_BYTES} bytes`,
    );
  }

  const { buffer, filename } = exportServer(server, game, configs);

  const form = new FormData();
  form.append('file', new Blob([buffer]), filename);

  const response = await safeFetch(`${baseUrl}/servers`, {
    method: 'POST',
    body: form,
    headers: authHeaders(token),
    timeoutMs: env.REPO_UPLOAD_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
  }).catch((err) => {
    // Preserve intentional blocks (SSRF, cross-origin redirects) so admins get
    // the real reason; only network failures are "unreachable".
    if (err instanceof BadRequestError) throw err;
    throw new BadGatewayError('Repository is unreachable');
  });

  if (response.status === 401 || response.status === 403) {
    rejectToken();
  }
  if (!response.ok) {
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
