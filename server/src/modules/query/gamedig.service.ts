import { lookup } from 'node:dns/promises';
import { GameDig, games as gamedigGames, type GameDigQueryOptions } from 'gamedig';
import { BadGatewayError, BadRequestError } from '@/shared/errors';
import { env } from '@/config';
import { isPrivateAddress } from '@/modules/repos/importer/remote-fetch';
import { plutoniumT5Type, queryPlutoniumT5 } from '@/modules/query/plutonium-t5';

export interface QueryOptions {
  type: string;
  host: string;
  port?: number;
  socketTimeout?: number;
  attemptTimeout?: number;
  maxRetries?: number;
}

export interface NormalizedStatus {
  online: boolean;
  type: string;
  host: string;
  port: number | null;
  name: string;
  map: string;
  password: boolean;
  playerCount: number;
  maxPlayers: number;
  players: Array<{ name: string; score: number | null }>;
  bots: Array<{ name: string; score: number | null }>;
  connect: string;
  ping: number;
  version: string;
  queriedAt: string;
  cached: boolean;
}

// Short-lived in-memory cache — game server queries are UDP and slow.
// Key: `${type}|${host}|${port ?? 'default'}`
const CACHE_MAX_ENTRIES = 1000;
const cache = new Map<string, { expiresAt: number; value: NormalizedStatus }>();

// Periodic sweep to evict expired entries (prevents unbounded growth).
let sweepStarted = false;
function ensureSweep(): void {
  if (sweepStarted) return;
  sweepStarted = true;
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(key);
    }
  }, 60_000).unref();
}

function cacheKey(type: string, host: string, port?: number): string {
  return `${type}|${host}|${port ?? 'default'}`;
}

function normalizePlayerCount(value: number | string | undefined): number {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : 0;
}

function normalize(raw: Awaited<ReturnType<typeof GameDig.query>>, type: string, host: string): NormalizedStatus {
  return {
    online: true,
    type,
    host,
    port: raw.queryPort || null,
    name: raw.name ?? '',
    map: raw.map ?? '',
    password: raw.password ?? false,
    playerCount: normalizePlayerCount(raw.numplayers),
    maxPlayers: normalizePlayerCount(raw.maxplayers),
    players: raw.players?.map((p) => ({
      name: p.name,
      score: p.raw?.score != null && Number.isFinite(Number(p.raw.score)) ? Number(p.raw.score) : null,
    })) ?? [],
    bots: raw.bots?.map((p) => ({
      name: p.name,
      score: p.raw?.score != null && Number.isFinite(Number(p.raw.score)) ? Number(p.raw.score) : null,
    })) ?? [],
    connect: raw.connect ?? '',
    ping: raw.ping ?? 0,
    version: raw.version ?? '',
    queriedAt: new Date().toISOString(),
    cached: false,
  };
}

/**
 * Reject hosts that resolve to loopback, private, link-local, or reserved
 * addresses. This is a SSRF guard — GameDig can send UDP/TCP/HTTP to any host.
 */
async function assertPublicHost(hostname: string): Promise<void> {
  // Strip IPv6 brackets before checking ([::1] -> ::1).
  const unbracketed = hostname.replace(/^\[|\]$/g, '');

  // Literal IPs — check directly.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(unbracketed) || unbracketed.includes(':')) {
    if (isPrivateAddress(unbracketed)) {
      throw new BadRequestError('Host resolves to a private or reserved address');
    }
    return;
  }

  // Hostnames — resolve and check all addresses.
  try {
    const addresses = await lookup(hostname, { all: true, verbatim: true });
    for (const address of addresses) {
      if (isPrivateAddress(address.address)) {
        throw new BadRequestError('Host resolves to a private or reserved address');
      }
    }
  } catch (err) {
    // If DNS resolution fails, let GameDig handle it (it will time out).
    if (err instanceof BadRequestError) throw err;
  }
}

export function isSupportedQueryType(type: string): boolean {
  return !type.startsWith('protocol-') && (type === plutoniumT5Type || Object.hasOwn(gamedigGames, type));
}

/**
 * Query a game server via GameDig. Results are cached for a short TTL
 * to avoid hammering servers from polling clients.
 */
export async function queryGameServer(
  options: QueryOptions,
  internal: { fresh?: boolean } = {},
): Promise<NormalizedStatus> {
  ensureSweep();

  if (options.type.startsWith('protocol-')) throw new BadRequestError('Protocol-prefixed types are not allowed');
  if (!isSupportedQueryType(options.type)) throw new BadRequestError(`Unknown GameDig type: ${options.type}`);

  if (env.GAMEDIG_SSRF_DENY_PRIVATE) {
    await assertPublicHost(options.host);
  }

  const key = cacheKey(options.type, options.host, options.port);
  const cached = cache.get(key);
  if (!internal.fresh && cached && cached.expiresAt > Date.now()) {
    return { ...cached.value, cached: true };
  }

  // Build options conditionally — passing explicit `undefined` overwrites
  // GameDig's own defaults (socketTimeout 2000ms, attemptTimeout 10000ms).
  const queryOptions: GameDigQueryOptions = {
    type: options.type,
    host: options.host,
    givenPortOnly: true,
    portCache: false,
  };
  if (options.port !== undefined) queryOptions.port = options.port;
  if (options.socketTimeout !== undefined) queryOptions.socketTimeout = options.socketTimeout;
  if (options.attemptTimeout !== undefined) queryOptions.attemptTimeout = options.attemptTimeout;
  if (options.maxRetries !== undefined && options.maxRetries >= 0) queryOptions.maxRetries = options.maxRetries;

  try {
    const status = options.type === plutoniumT5Type
      ? await queryPlutoniumT5(options)
      : normalize(await GameDig.query(queryOptions), options.type, options.host);

    // Enforce cache size limit — evict oldest entries if exceeded.
    if (cache.size >= CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }

    cache.set(key, {
      expiresAt: Date.now() + env.GAMEDIG_CACHE_TTL_MS,
      value: status,
    });

    return status;
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    const message = err instanceof Error ? err.message : 'Unknown error';
    throw new BadGatewayError(`Game server query failed: ${message}`);
  }
}

/** Clear the status cache. Useful for testing. */
export function clearStatusCache(): void {
  cache.clear();
}
