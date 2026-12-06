import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import { db } from '../../../db/client';
import { repos } from '../../../db/schema';
import {
  BadRequestError,
  BadGatewayError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors';
import { env } from '../../../config';
import { broadcast } from '../../../ws';
import { GameResource } from '../../games/games.resource';
import {
  normalizeBaseUrl,
  readJsonWithLimit,
  safeFetch,
  streamResponseToFile,
} from './remote-fetch';
import { repoManifestSchema } from './manifest-map';
import { acquireTransferLease } from '@/shared/utils/transfer-admission';
import { importGameFromPath } from '@/modules/games/games.import';
import type { RepoImportOptions } from '@/modules/repos/importer/import-progress';
import { selectRepoRevision, selectVerifiedRepoRevision } from './revision-selection';
import { ServerResource } from '@/modules/servers/servers.resource';
import { servers } from '@/db/schema';
import { ROLES } from '@/shared/permissions';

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
 * Import a game from a remote repo as a brand-new local copy: metadata, images,
 * and the nested game archive. Always inserts a fresh row (new UUID).
 */
export async function importGameFromRepo(repoId: number, remoteGameId: string, signal?: AbortSignal, options?: RepoImportOptions,
  upgrade?: { gameId: string; localToken: string; generation: string; revision: number; digest: string; currentRevision: number; currentDigest: string }) {
  const timeout = AbortSignal.timeout(env.REPO_IMPORT_TIMEOUT_MS);
  signal = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const [repo] = await db.select().from(repos).where(eq(repos.id, repoId)).limit(1);
  if (!repo) throw new NotFoundError('Repository not found');
  const baseUrl = normalizeBaseUrl(repo.baseUrl);
  const itemUrl = `${baseUrl}/games/${encodeURIComponent(remoteGameId)}`;
  const revisionOptions = { timeoutMs: env.REPO_HTTP_TIMEOUT_MS, denyPrivate: env.REPO_SSRF_DENY_PRIVATE, signal };
  const selectRevision = async () => {
    if (options?.selectedRevision) return selectVerifiedRepoRevision(itemUrl, revisionOptions, options.selectedRevision);
    const latest = await selectRepoRevision(itemUrl, revisionOptions);
    if (upgrade && (!latest || latest.generation !== upgrade.generation || latest.revision < upgrade.revision)) {
      throw new ConflictError('Repository generation or revision changed');
    }
    const selected = upgrade && latest?.revision !== upgrade.revision
      ? await selectRepoRevision(itemUrl, revisionOptions, upgrade.revision + 1)
      : latest;
    if (upgrade && (!selected || selected.generation !== upgrade.generation || selected.revision !== upgrade.revision || selected.sha256 !== upgrade.digest)) {
      throw new ConflictError('Selected repository revision does not match');
    }
    if (upgrade) {
      const current = await selectRepoRevision(itemUrl, revisionOptions, upgrade.currentRevision + 1);
      if (!current || current.generation !== upgrade.generation || current.revision !== upgrade.currentRevision || current.sha256 !== upgrade.currentDigest) {
        throw new ConflictError('Current game provenance does not match repository history');
      }
    }
    return selected;
  };
  const revision = await selectRevision();
  const selectedUrl = revision ? `${itemUrl}/versions/${revision.generation}/${revision.revision}` : itemUrl;

  // 1. Fetch and validate the manifest (fail fast before downloading).
  const manifestResponse = await safeFetch(`${selectedUrl}/manifest`, {
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
    signal,
  }).catch(() => {
    throw new BadGatewayError('Repository is unreachable');
  });

  if (manifestResponse.status === 404) {
    await manifestResponse.body?.cancel().catch(() => {});
    throw new NotFoundError('Game not found in repository');
  }
  if (!manifestResponse.ok) {
    await manifestResponse.body?.cancel().catch(() => {});
    throw new BadGatewayError(`Repository returned ${manifestResponse.status} for the manifest`);
  }

  const manifestJson = await readJsonWithLimit(manifestResponse, MANIFEST_MAX_BYTES).catch(() => {
    throw new BadGatewayError('Repository returned an invalid manifest');
  });
  const parsed = repoManifestSchema.safeParse(manifestJson);
  if (!parsed.success) {
    throw new ValidationError('Invalid manifest from repository', parsed.error.flatten().fieldErrors);
  }
  if (parsed.data.id !== remoteGameId) {
    throw new ValidationError('Manifest id does not match the requested game');
  }

  // 2. Download the export zip to a temp file.
  const lease = options?.lease ?? acquireTransferLease();
  let directory: string | undefined;
  try {
    options?.onProgress({ phase: 'downloading', name: parsed.data.name });
    directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'lannexus-import-'));
    const tempZip = path.join(directory, 'export.zip');
    const downloadResponse = await safeFetch(`${selectedUrl}/download`, {
      timeoutMs: env.REPO_IMPORT_TIMEOUT_MS,
      denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
      signal,
    }).catch(() => {
      throw new BadGatewayError('Repository is unreachable');
    });

    if (downloadResponse.status === 404) {
      await downloadResponse.body?.cancel().catch(() => {});
      throw new NotFoundError('Game archive not found in repository');
    }
    if (!downloadResponse.ok) {
      await downloadResponse.body?.cancel().catch(() => {});
      throw new BadGatewayError(`Repository returned ${downloadResponse.status} for the archive`);
    }

    await streamResponseToFile(downloadResponse, tempZip, env.REPO_IMPORT_MAX_BYTES, options && {
      listedBytes: revision?.size ?? options.listedBytes,
      onProgress: download => options.onProgress({ phase: 'downloading', download }),
    }, { signal, expected: revision ?? undefined });
    if (!isZipFile(tempZip)) {
      throw new BadRequestError('Repository did not return a valid ZIP archive');
    }

    options?.onProgress({ phase: 'extracting' });
    const game = await importGameFromPath(tempZip, { sourceRepoId: repo.id, endpointManifest: parsed.data, expectedLibraryFiles: parsed.data.libraryFiles ?? { version: 1, items: [] }, expectedManifest: revision ? manifestJson : undefined, revision: revision ?? undefined, signal, lease,
      upgrade: upgrade ? { gameId: upgrade.gameId, localToken: upgrade.localToken, repoId, remoteId: remoteGameId, baseUrl: repo.baseUrl,
        verifyRemote: async () => { const selected = await selectRevision(); if (selected?.size !== revision?.size) throw new ConflictError('Selected repository revision changed'); } } : undefined });
    const resource = GameResource.make(game);
    if (upgrade) {
      broadcast({ type: 'game:updated', payload: resource as never }, { roles: [ROLES.ADMIN] });
      for (const server of db.select().from(servers).where(eq(servers.gameId, game.id)).all()) {
        broadcast({ type: 'server:updated', payload: ServerResource.make(server) as never }, { roles: [ROLES.ADMIN] });
      }
    } else broadcast({ type: 'game:created', payload: resource as never });
    return resource;
  } finally {
    try { if (directory) await fs.promises.rm(directory, { recursive: true, force: true }); }
    finally { if (!options) lease.release(); }
  }
}
