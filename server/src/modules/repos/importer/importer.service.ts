import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import { db } from '../../../db/client';
import { games, repos, type Game } from '../../../db/schema';
import {
  BadRequestError,
  BadGatewayError,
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
import { extractRepoZip } from './zip-extract';
import { buildGameInsert, repoManifestSchema } from './manifest-map';
import { acquireTransfer } from '@/shared/utils/transfer-admission';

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
export async function importGameFromRepo(repoId: number, remoteGameId: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(env.REPO_IMPORT_TIMEOUT_MS);
  signal = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const [repo] = await db.select().from(repos).where(eq(repos.id, repoId)).limit(1);
  if (!repo) throw new NotFoundError('Repository not found');
  const baseUrl = normalizeBaseUrl(repo.baseUrl);

  // 1. Fetch and validate the manifest (fail fast before downloading).
  const manifestResponse = await safeFetch(`${baseUrl}/games/${remoteGameId}/manifest`, {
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
  const release = acquireTransfer();
  let directory: string | undefined;
  try {
    directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'lannexus-import-'));
    const tempZip = path.join(directory, 'export.zip');
    const downloadResponse = await safeFetch(`${baseUrl}/games/${remoteGameId}/download`, {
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

    await streamResponseToFile(downloadResponse, tempZip, env.REPO_IMPORT_MAX_BYTES);
    if (!isZipFile(tempZip)) {
      throw new BadRequestError('Repository did not return a valid ZIP archive');
    }

    // 3. Extract images and the nested game archive.
    const extracted = await extractRepoZip(tempZip, {
      maxEntryBytes: env.REPO_IMPORT_MAX_ENTRY_BYTES,
      maxTotalBytes: env.REPO_IMPORT_MAX_TOTAL_BYTES,
      maxEntryCount: env.REPO_IMPORT_MAX_ENTRIES,
      signal,
    });

    // 4. Insert a fresh local copy, cleaning up files if the insert fails.
    let game: Game | undefined;
    try {
      signal.throwIfAborted();
      const newId = crypto.randomUUID();
      [game] = await db
        .insert(games)
        .values(buildGameInsert(parsed.data, extracted, { repoId: repo.id, newId })).returning();
    } catch (err) {
      await Promise.allSettled(extracted.writtenFiles.map((file) => fs.promises.rm(file, { force: true })));
      throw err;
    }
    const resource = GameResource.make(game!);
    broadcast({ type: 'game:created', payload: resource as never });
    return resource;
  } finally {
    try { if (directory) await fs.promises.rm(directory, { recursive: true, force: true }); }
    finally { release(); }
  }
}
