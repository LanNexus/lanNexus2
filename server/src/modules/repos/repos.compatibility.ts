import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { version as localVersion } from '../../../package.json';
import { db } from '@/db/client';
import { repos } from '@/db/schema';
import { env } from '@/config';
import { BadGatewayError, BadRequestError, NotFoundError } from '@/shared/errors';
import { normalizeBaseUrl, readJsonWithLimit, safeFetch } from './importer/remote-fetch';
import { repoRevisionSelectionSchema, selectVerifiedRepoRevision, type RepoRevisionSelection } from './importer/revision-selection';
import { z } from 'zod';

export const compatibilityQuerySchema = z.union([
  repoRevisionSelectionSchema.extend({ revision: z.coerce.number().int().positive().safe(), size: z.coerce.number().int().nonnegative().safe() }),
  z.object({}).strict(),
]);

export type CompatibilityStatus = 'compatible' | 'too_old' | 'newer' | 'unknown';

export function compareVersions(source: unknown, local: string): CompatibilityStatus {
  const parse = (value: unknown) => {
    if (typeof value !== 'string' || value.length > 100) return null;
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
    if (!match) return null;
    const numbers = match.slice(1).map(Number);
    return numbers.every(Number.isSafeInteger) ? numbers : null;
  };
  const sourceParts = parse(source);
  const localParts = parse(local);
  if (!sourceParts || !localParts) return 'unknown';
  if (sourceParts[0]! < localParts[0]!) return 'too_old';
  if (sourceParts[0]! > localParts[0]! || sourceParts[1]! > localParts[1]!) return 'newer';
  return 'compatible';
}

async function checkCompatibility(req: Request, res: Response, kind: 'games' | 'servers') {
  res.setHeader('Cache-Control', 'private, no-store');
  const id = Number(req.params.id);
  const itemId = kind === 'games' ? req.params.gameId : req.params.serverId;
  const repo = db.select().from(repos).where(eq(repos.id, id)).get();
  if (!repo) throw new NotFoundError('Repository not found');
  const itemUrl = `${normalizeBaseUrl(repo.baseUrl)}/${kind}/${encodeURIComponent(String(itemId))}`;
  const selection = 'generation' in req.query ? req.query as unknown as RepoRevisionSelection : undefined;
  const revision = selection ? await selectVerifiedRepoRevision(itemUrl, {
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
    signal: AbortSignal.timeout(env.REPO_HTTP_TIMEOUT_MS),
  }, selection) : undefined;
  const manifestUrl = revision ? `${itemUrl}/versions/${revision.generation}/${revision.revision}/manifest` : `${itemUrl}/manifest`;
  const response = await safeFetch(manifestUrl, {
    timeoutMs: env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
  }).catch(error => {
    if (error instanceof BadRequestError) throw error;
    throw new BadGatewayError('Repository is unreachable');
  });
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    throw new NotFoundError('Item not found in repository');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new BadGatewayError(`Repository returned ${response.status} for the manifest`);
  }
  const manifest = await readJsonWithLimit(response, 1_000_000).catch(() => {
    throw new BadGatewayError('Repository returned an invalid manifest');
  });
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || String((manifest as Record<string, unknown>).id) !== itemId) {
    throw new BadGatewayError('Repository returned an invalid manifest');
  }
  const value = (manifest as Record<string, unknown>).appVersion;
  const sourceVersion = typeof value === 'string' && value.length <= 100 ? value : null;
  return { sourceVersion, localVersion, status: compareVersions(sourceVersion, localVersion) };
}

export const checkGameCompatibility = (req: Request, res: Response) => checkCompatibility(req, res, 'games');
export const checkServerCompatibility = (req: Request, res: Response) => checkCompatibility(req, res, 'servers');