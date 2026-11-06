import type { Repo } from '../../db/schema';
import { readJsonWithLimit, rewriteRemoteImageUrls, safeFetch } from './importer/remote-fetch';

const LIST_MAX_BYTES = 10_000_000;

/** Page size requested from each remote repo while aggregating. */
export const AGGREGATE_PER_PAGE = 100;
/** Hard cap on pages fetched per repo (100 * 20 = 2000 games per repo). */
export const AGGREGATE_MAX_PAGES_PER_REPO = 20;
/** Global wall-clock budget for the whole aggregation request. */
export const AGGREGATE_DEADLINE_MS = 60_000;
/** Hard cap on merged games, enforced while accumulating and again before paging. */
export const AGGREGATE_MAX_TOTAL_GAMES = 5000;
/** Maximum repositories fetched concurrently. */
export const AGGREGATE_CONCURRENCY = 5;

export interface RepoFetchStatus {
  repoId: number;
  name: string;
  ok: boolean;
  count: number;
  error?: string;
  truncated?: boolean;
}

export interface AggregateFetchResult {
  items: Record<string, unknown>[];
  statuses: RepoFetchStatus[];
  truncated: boolean;
}

export interface AggregateFetchOptions {
  search?: string;
  type?: string;
  status?: string;
  timeoutMs: number;
  denyPrivate: boolean;
  apiPrefix: string;
}

interface RemoteListMeta {
  total?: unknown;
}

interface RepoFetchOutcome extends RepoFetchStatus {
  items: Record<string, unknown>[];
}

/**
 * Shared across all repos so the total number of collected games is bounded
 * while accumulating, not only after every repo has been fetched.
 */
interface AggregateBudget {
  items: number;
}

function buildQueryString(page: number, opts: AggregateFetchOptions): string {
  const params = new URLSearchParams();
  params.set('page', String(page));
  params.set('perPage', String(AGGREGATE_PER_PAGE));
  if (opts.search) params.set('search', opts.search);
  if (opts.type) params.set('type', opts.type);
  if (opts.status) params.set('status', opts.status);
  return params.toString();
}

function failed(repo: Repo, items: Record<string, unknown>[], error: string): RepoFetchOutcome {
  return { repoId: repo.id, name: repo.name, ok: false, count: items.length, items, error };
}

/** Run `fn` over `items` with at most `limit` executions in flight. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const workers: Promise<void>[] = [];
  const workerCount = Math.max(1, Math.min(limit, items.length));

  for (let worker = 0; worker < workerCount; worker++) {
    workers.push(
      (async () => {
        while (next < items.length) {
          const index = next++;
          const item = items[index];
          if (item === undefined) continue;
          results[index] = await fn(item, index);
        }
      })(),
    );
  }

  await Promise.all(workers);
  return results;
}

async function fetchRepoGames(
  repo: Repo,
  opts: AggregateFetchOptions,
  isExpired: () => boolean,
  budget: AggregateBudget,
): Promise<RepoFetchOutcome> {
  const items: Record<string, unknown>[] = [];
  const baseUrl = repo.baseUrl.replace(/\/+$/, '');
  let truncated = false;

  for (let page = 1; page <= AGGREGATE_MAX_PAGES_PER_REPO; page++) {
    if (isExpired()) {
      return {
        repoId: repo.id,
        name: repo.name,
        ok: true,
        count: items.length,
        items,
        truncated: true,
      };
    }

    const queryString = buildQueryString(page, opts);
    let response: Response;
    try {
      response = await safeFetch(`${baseUrl}/games?${queryString}`, {
        timeoutMs: opts.timeoutMs,
        denyPrivate: opts.denyPrivate,
      });
    } catch (err) {
      return failed(repo, items, err instanceof Error ? err.message : 'Repository is unreachable');
    }

    if (!response.ok) {
      return failed(repo, items, `Repository returned ${response.status} for the game list`);
    }

    let data: unknown;
    try {
      data = await readJsonWithLimit(response, LIST_MAX_BYTES);
    } catch {
      return failed(repo, items, 'Repository returned an invalid game list');
    }

    const payload = data as { items?: unknown; meta?: unknown } | null;
    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      !Array.isArray(payload.items)
    ) {
      return failed(repo, items, 'Repository returned an invalid game list');
    }

    const rawItems = payload.items;
    if (rawItems.some((item) => typeof item !== 'object' || item === null || Array.isArray(item))) {
      return failed(repo, items, 'Repository returned an invalid game list');
    }

    for (const raw of rawItems as Record<string, unknown>[]) {
      // A game without a usable id would collide in the client's keyed list.
      if (typeof raw.id !== 'string' || raw.id.length === 0) continue;
      if (budget.items >= AGGREGATE_MAX_TOTAL_GAMES) {
        truncated = true;
        break;
      }
      const item = rewriteRemoteImageUrls(raw, repo.id, opts.apiPrefix);
      if (typeof item.name !== 'string' || item.name.trim().length === 0) item.name = 'Unknown';
      items.push(item);
      budget.items++;
    }

    const meta = payload.meta;
    const total =
      meta && typeof meta === 'object' && typeof (meta as RemoteListMeta).total === 'number'
        ? ((meta as RemoteListMeta).total as number)
        : undefined;

    if (truncated) break;
    if (rawItems.length === 0) break;
    if (total !== undefined && items.length >= total) break;
    if (page === AGGREGATE_MAX_PAGES_PER_REPO) {
      return {
        repoId: repo.id,
        name: repo.name,
        ok: true,
        count: items.length,
        items,
        truncated: true,
      };
    }
  }

  return { repoId: repo.id, name: repo.name, ok: true, count: items.length, items, truncated };
}

/**
 * Fetch every game from every registered repository with a bounded number of
 * concurrent repos. A repository that fails mid-pagination keeps the games it
 * already returned and is marked `ok: false`, so one dead repo never fails the
 * whole request.
 */
export async function fetchAllRemoteGames(
  repoRows: Repo[],
  opts: AggregateFetchOptions,
): Promise<AggregateFetchResult> {
  const start = Date.now();
  const isExpired = () => Date.now() - start >= AGGREGATE_DEADLINE_MS;
  const budget: AggregateBudget = { items: 0 };

  const results = await mapWithConcurrency(repoRows, AGGREGATE_CONCURRENCY, (repo) =>
    fetchRepoGames(repo, opts, isExpired, budget),
  );

  const items: Record<string, unknown>[] = [];
  const statuses: RepoFetchStatus[] = [];
  let truncated = false;

  for (const result of results) {
    const { items: repoItems, ...status } = result;
    for (const item of repoItems) {
      item.repoId = status.repoId;
      item.repoName = status.name;
    }
    items.push(...repoItems);
    statuses.push(status);
    if (status.truncated) truncated = true;
  }

  return { items, statuses, truncated };
}
