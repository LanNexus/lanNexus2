import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db/client';
import { repos } from '@/db/schema';
import { env } from '@/config';
import { AppError, BadGatewayError, ConflictError, NotFoundError } from '@/shared/errors';
import { normalizeBaseUrl, readJsonWithLimit, safeFetch } from './importer/remote-fetch';
import { authHeaders, rejectToken, requireToken } from './proxy.service';

const MAX_JSON_BYTES = 1_000_000;
const revisionItemSchema = z.object({
  generation: z.string().uuid(),
  revision: z.number().int().positive().safe(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().nonnegative().safe(),
  createdAt: z.string().datetime(),
});
const revisionListSchema = z.object({
  items: z.array(revisionItemSchema).max(100),
  nextBefore: z.number().int().positive().safe().nullable(),
});

type Kind = 'games' | 'servers';
type Action = 'list' | 'manifest' | 'promote';

async function proxyRevision(req: Request, res: Response, kind: Kind, action: Action) {
  res.setHeader('Cache-Control', 'private, no-store');
  const itemId = String(kind === 'games' ? req.params.gameId : req.params.serverId);
  const repo = db.select().from(repos).where(eq(repos.id, Number(req.params.id))).get();
  if (!repo) throw new NotFoundError('Repository not found');

  let url = `${normalizeBaseUrl(repo.baseUrl)}/${kind}/${encodeURIComponent(itemId)}/versions`;
  if (action !== 'list') {
    url += `/${encodeURIComponent(String(req.params.generation))}/${encodeURIComponent(String(req.params.revision))}/${action}`;
  } else if (req.query.before !== undefined) {
    url += `?${new URLSearchParams({ before: String(req.query.before) })}`;
  }
  const response = await safeFetch(url, {
    timeoutMs: action === 'promote' ? env.REPO_UPLOAD_TIMEOUT_MS : env.REPO_HTTP_TIMEOUT_MS,
    denyPrivate: env.REPO_SSRF_DENY_PRIVATE,
    ...(action === 'promote' ? {
      method: 'POST',
      headers: { ...authHeaders(requireToken(repo)), 'content-type': 'application/json' },
      body: JSON.stringify({ expectedLatestRevision: req.body.expectedLatestRevision }),
    } : {}),
  }).catch(error => {
    if (error instanceof AppError) throw error;
    throw new BadGatewayError('Repository is unreachable');
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (action === 'promote' && (response.status === 401 || response.status === 403)) rejectToken();
    if (response.status === 404) throw new NotFoundError('Revision or revision endpoint not found in repository');
    if (action === 'promote' && response.status === 409) throw new ConflictError('Repository revision has changed');
    throw new BadGatewayError(`Repository returned ${response.status} for revision ${action}`);
  }
  if (action === 'promote' && response.status !== 201) {
    await response.body?.cancel().catch(() => {});
    throw new BadGatewayError('Repository returned an invalid promotion status');
  }

  const data = await readJsonWithLimit(response, MAX_JSON_BYTES).catch(() => {
    throw new BadGatewayError('Repository returned an invalid revision response');
  });
  if (action === 'list') {
    const parsed = revisionListSchema.safeParse(data);
    if (!parsed.success) throw new BadGatewayError('Repository returned an invalid revision response');
    return parsed.data;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new BadGatewayError('Repository returned an invalid revision response');
  }
  const remoteId = (data as Record<string, unknown>).id;
  if ((typeof remoteId !== 'string' && (kind !== 'servers' || typeof remoteId !== 'number')) || String(remoteId) !== itemId) {
    throw new BadGatewayError('Repository returned an invalid revision response');
  }
  if (action === 'promote') {
    res.status(201);
    return { id: itemId };
  }
  return data;
}

export const listGameRevisions = (req: Request, res: Response) => proxyRevision(req, res, 'games', 'list');
export const listServerRevisions = (req: Request, res: Response) => proxyRevision(req, res, 'servers', 'list');
export const getGameRevisionManifest = (req: Request, res: Response) => proxyRevision(req, res, 'games', 'manifest');
export const getServerRevisionManifest = (req: Request, res: Response) => proxyRevision(req, res, 'servers', 'manifest');
export const promoteGameRevision = (req: Request, res: Response) => proxyRevision(req, res, 'games', 'promote');
export const promoteServerRevision = (req: Request, res: Response) => proxyRevision(req, res, 'servers', 'promote');