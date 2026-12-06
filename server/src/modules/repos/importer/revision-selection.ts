import { z } from 'zod';
import { AppError, BadGatewayError, BadRequestError, ConflictError } from '@/shared/errors';
import { readJsonWithLimit, safeFetch } from './remote-fetch';

export function isRepoTransportError(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) ||
    (error instanceof Error && 'code' in error && typeof error.code === 'string' && /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)$/.test(error.code));
}

const revisionSchema = z.object({
  generation: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  revision: z.number().int().positive().safe(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().nonnegative().safe(),
  createdAt: z.string().datetime(),
});

const listSchema = z.object({
  items: z.array(revisionSchema).min(1).max(100),
  nextBefore: z.number().int().positive().safe().nullable(),
});

export type RepoRevision = z.infer<typeof revisionSchema>;
export const repoRevisionSelectionSchema = revisionSchema.pick({ generation: true, revision: true, sha256: true, size: true }).strict();
export type RepoRevisionSelection = z.infer<typeof repoRevisionSelectionSchema>;

export async function selectRepoRevision(
  itemUrl: string,
  options: { timeoutMs: number; denyPrivate: boolean; signal: AbortSignal },
  before?: number,
): Promise<RepoRevision | null> {
  const response = await safeFetch(`${itemUrl}/versions${before === undefined ? '' : `?before=${before}`}`, options).catch(error => {
    if (error instanceof AppError) throw error;
    options.signal.throwIfAborted();
    if (isRepoTransportError(error)) throw new BadGatewayError('Repository is unreachable');
    throw error;
  });
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new BadGatewayError(`Repository returned ${response.status} for revision list`);
  }
  const data = await readJsonWithLimit(response, 1_000_000).catch(error => {
    options.signal.throwIfAborted();
    if (error instanceof BadRequestError || isRepoTransportError(error)) throw new BadGatewayError('Repository returned an invalid revision list');
    throw error;
  });
  const parsed = listSchema.safeParse(data);
  if (!parsed.success || parsed.data.items.some((item, index, items) =>
    index > 0 && (item.generation !== items[0]!.generation || item.revision >= items[index - 1]!.revision)
  )) throw new BadGatewayError('Repository returned an invalid revision list');
  return parsed.data.items[0]!;
}

export async function selectVerifiedRepoRevision(
  itemUrl: string,
  options: { timeoutMs: number; denyPrivate: boolean; signal: AbortSignal },
  requested: RepoRevisionSelection,
): Promise<RepoRevision> {
  const latest = await selectRepoRevision(itemUrl, options);
  if (!latest || latest.generation !== requested.generation || latest.revision < requested.revision) {
    throw new ConflictError('Repository generation or revision changed');
  }
  const selected = latest.revision === requested.revision
    ? latest
    : await selectRepoRevision(itemUrl, options, requested.revision + 1);
  if (!selected || selected.generation !== requested.generation || selected.revision !== requested.revision ||
      selected.sha256 !== requested.sha256 || selected.size !== requested.size) {
    throw new ConflictError('Selected repository revision does not match');
  }
  return selected;
}