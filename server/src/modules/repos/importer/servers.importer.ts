import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import { db } from '../../../db/client';
import { repos } from '../../../db/schema';
import {
  BadRequestError,
  BadGatewayError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors';
import { env } from '../../../config';
import { broadcast } from '../../../ws';
import { ServerResource } from '../../servers/servers.resource';
import { importServerFromPath } from '../../servers/servers.export';
import {
  normalizeBaseUrl,
  readJsonWithLimit,
  safeFetch,
  streamResponseToFile,
} from './remote-fetch';
import { remoteServerId, remoteServerManifestSchema } from './servers.manifest-map';
import { acquireTransferLease } from '@/shared/utils/transfer-admission';
import type { RepoImportOptions } from '@/modules/repos/importer/import-progress';
import { selectRepoRevision, selectVerifiedRepoRevision } from './revision-selection';

const MANIFEST_MAX_BYTES = 1_000_000;

function isZipFile(filePath: string): boolean {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, header, 0, 4, 0);
    return (
      bytesRead === 4 &&
      header[0] === 0x50 &&
      header[1] === 0x4b &&
      header[2] === 0x03 &&
      header[3] === 0x04
    );
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Import a game server from a remote repo as a brand-new local copy: metadata,
 * archive, and config files. Always inserts a fresh row and records the remote
 * provenance. The server is imported unassigned because agent ids from the
 * remote host are meaningless locally.
 */
export async function importServerFromRepo(repoId: number, remoteServerIdParam: string, signal?: AbortSignal, options?: RepoImportOptions) {
  const timeout = AbortSignal.timeout(env.REPO_IMPORT_TIMEOUT_MS);
  signal = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const [repo] = await db.select().from(repos).where(eq(repos.id, repoId)).limit(1);
  if (!repo) throw new NotFoundError('Repository not found');
  const baseUrl = normalizeBaseUrl(repo.baseUrl);
  const itemUrl = `${baseUrl}/servers/${encodeURIComponent(remoteServerIdParam)}`;
  const revisionOptions = { timeoutMs: env.REPO_HTTP_TIMEOUT_MS, denyPrivate: env.REPO_SSRF_DENY_PRIVATE, signal };
  const revision = options?.selectedRevision
    ? await selectVerifiedRepoRevision(itemUrl, revisionOptions, options.selectedRevision)
    : await selectRepoRevision(itemUrl, revisionOptions);
  const selectedUrl = revision ? `${itemUrl}/versions/${revision.generation}/${revision.revision}` : itemUrl;

  // 1. Fetch and validate the manifest (fail fast before downloading).
  const manifestResponse = await safeFetch(
    `${selectedUrl}/manifest`,
    {
      timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
      denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
      signal,
    },
  ).catch((err) => {
    // Preserve intentional blocks (SSRF, cross-origin redirects) so admins get
    // the real reason; only network failures are "unreachable".
    if (err instanceof BadRequestError) throw err;
    throw new BadGatewayError('Repository is unreachable');
  });

  if (manifestResponse.status === 404) {
    await manifestResponse.body?.cancel().catch(() => {});
    throw new NotFoundError('Server not found in repository');
  }
  if (!manifestResponse.ok) {
    await manifestResponse.body?.cancel().catch(() => {});
    throw new BadGatewayError(
      `Repository returned ${manifestResponse.status} for the manifest`,
    );
  }

  const manifestJson = await readJsonWithLimit(manifestResponse, MANIFEST_MAX_BYTES).catch(
    () => {
      throw new BadGatewayError('Repository returned an invalid manifest');
    },
  );
  const parsed = remoteServerManifestSchema.safeParse(manifestJson);
  if (!parsed.success) {
    throw new ValidationError(
      'Invalid server manifest from repository',
      parsed.error.flatten().fieldErrors,
    );
  }
  if (remoteServerId(parsed.data) !== remoteServerIdParam) {
    throw new ValidationError('Manifest id does not match the requested server');
  }

  // 2. Download the export zip to a temp file.
  const lease = options?.lease ?? acquireTransferLease();
  let directory: string | undefined;
  try {
    options?.onProgress({ phase: 'downloading', name: parsed.data.name });
    directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'lannexus-import-'));
    const tempZip = path.join(directory, 'export.zip');
    const downloadResponse = await safeFetch(
      `${selectedUrl}/download`,
      {
        timeoutMs: env.REPO_IMPORT_TIMEOUT_MS,
        denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
        signal,
      },
    ).catch((err) => {
      if (err instanceof BadRequestError) throw err;
      throw new BadGatewayError('Repository is unreachable');
    });

    if (downloadResponse.status === 404) {
      await downloadResponse.body?.cancel().catch(() => {});
      throw new NotFoundError('Server archive not found in repository');
    }
    if (!downloadResponse.ok) {
      await downloadResponse.body?.cancel().catch(() => {});
      throw new BadGatewayError(
        `Repository returned ${downloadResponse.status} for the archive`,
      );
    }

    await streamResponseToFile(downloadResponse, tempZip, env.REPO_IMPORT_MAX_BYTES, options && {
      listedBytes: revision?.size ?? options.listedBytes,
      onProgress: download => options.onProgress({ phase: 'downloading', download }),
    }, { signal, expected: revision ?? undefined });
    if (!isZipFile(tempZip)) {
      throw new BadRequestError('Repository did not return a valid ZIP archive');
    }

    // 3. Import as a fresh local copy; foreign agent ids never resolve locally.
    options?.onProgress({ phase: 'extracting' });
    const server = await importServerFromPath(tempZip, {
      sourceRepoId: repo.id,
      sourceServerId: remoteServerIdParam,
      agentIdMode: 'ignore',
      maxEntryBytes: env.REPO_IMPORT_MAX_ENTRY_BYTES,
      maxTotalBytes: env.REPO_IMPORT_MAX_TOTAL_BYTES,
      signal,
      lease,
      expectedLibraryFiles: parsed.data.libraryFiles ?? { version: 1, items: [] },
      expectedManifest: revision ? manifestJson : undefined,
      revision: revision ?? undefined,
    });

    const resource = ServerResource.make(server);
    broadcast({ type: 'server:created', payload: resource as never });
    return resource;
  } finally {
    try { if (directory) await fs.promises.rm(directory, { recursive: true, force: true }); }
    finally { if (!options) lease.release(); }
  }
}
