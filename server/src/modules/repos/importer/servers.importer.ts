import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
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
export async function importServerFromRepo(repoId: number, remoteServerIdParam: string) {
  const [repo] = await db.select().from(repos).where(eq(repos.id, repoId)).limit(1);
  if (!repo) throw new NotFoundError('Repository not found');
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  // 1. Fetch and validate the manifest (fail fast before downloading).
  const manifestResponse = await safeFetch(
    `${baseUrl}/servers/${remoteServerIdParam}/manifest`,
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

  if (manifestResponse.status === 404) {
    throw new NotFoundError('Server not found in repository');
  }
  if (!manifestResponse.ok) {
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
  const tempZip = path.join(os.tmpdir(), `repo-import-${crypto.randomUUID()}.zip`);
  try {
    const downloadResponse = await safeFetch(
      `${baseUrl}/servers/${remoteServerIdParam}/download`,
      {
        timeoutMs: env.REPO_IMPORT_TIMEOUT_MS,
        denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
      },
    ).catch((err) => {
      if (err instanceof BadRequestError) throw err;
      throw new BadGatewayError('Repository is unreachable');
    });

    if (downloadResponse.status === 404) {
      throw new NotFoundError('Server archive not found in repository');
    }
    if (!downloadResponse.ok) {
      throw new BadGatewayError(
        `Repository returned ${downloadResponse.status} for the archive`,
      );
    }

    // AdmZip buffers the whole export in memory during import, so the download
    // is bounded by the smaller of the import cap and the upload/memory budget
    // rather than REPO_IMPORT_MAX_BYTES alone.
    const maxBytes = Math.min(env.REPO_IMPORT_MAX_BYTES, env.REPO_UPLOAD_MAX_BYTES);
    await streamResponseToFile(downloadResponse, tempZip, maxBytes);
    if (!isZipFile(tempZip)) {
      throw new BadRequestError('Repository did not return a valid ZIP archive');
    }

    // 3. Import as a fresh local copy. Remote imports are always unassigned and
    // bounded by the same memory budget as an upload because AdmZip buffers
    // each entry in memory.
    const server = await importServerFromPath(tempZip, {
      sourceRepoId: repo.id,
      sourceServerId: remoteServerIdParam,
      agentIdMode: 'ignore',
      maxEntryBytes: env.REPO_UPLOAD_MAX_BYTES,
      maxTotalBytes: env.REPO_UPLOAD_MAX_BYTES,
    });

    const resource = ServerResource.make(server);
    broadcast({ type: 'server:created', payload: resource as never });
    return resource;
  } finally {
    await fs.promises.rm(tempZip, { force: true }).catch(() => {});
  }
}
