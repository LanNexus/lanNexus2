import { GameDig } from 'gamedig';
import { BadGatewayError } from '../../shared/errors';
import { env } from '../../config';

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
const cache = new Map<string, { expiresAt: number; value: NormalizedStatus }>();

function cacheKey(type: string, host: string, port?: number): string {
  return `${type}|${host}|${port ?? 'default'}`;
}

function normalize(raw: Awaited<ReturnType<typeof GameDig.query>>, type: string, host: string): NormalizedStatus {
  return {
    online: true,
    type,
    host,
    port: raw.queryPort ?? null,
    name: raw.name ?? '',
    map: raw.map ?? '',
    password: raw.password ?? false,
    playerCount: raw.numplayers ?? 0,
    maxPlayers: raw.maxplayers ?? 0,
    players: raw.players?.map((p) => ({
      name: p.name,
      score: p.raw?.score != null ? Number(p.raw.score) : null,
    })) ?? [],
    bots: raw.bots?.map((p) => ({
      name: p.name,
      score: p.raw?.score != null ? Number(p.raw.score) : null,
    })) ?? [],
    connect: raw.connect ?? '',
    ping: raw.ping ?? 0,
    version: raw.version ?? '',
    queriedAt: new Date().toISOString(),
    cached: false,
  };
}

/**
 * Query a game server via GameDig. Results are cached for a short TTL
 * to avoid hammering servers from polling clients.
 */
export async function queryGameServer(options: QueryOptions): Promise<NormalizedStatus> {
  const key = cacheKey(options.type, options.host, options.port);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.value, cached: true };
  }

  try {
    const raw = await GameDig.query({
      type: options.type,
      host: options.host,
      port: options.port,
      socketTimeout: options.socketTimeout,
      attemptTimeout: options.attemptTimeout,
      maxRetries: options.maxRetries,
    });

    const status = normalize(raw, options.type, options.host);

    cache.set(key, {
      expiresAt: Date.now() + env.GAMEDIG_CACHE_TTL_MS,
      value: status,
    });

    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    throw new BadGatewayError(`Game server query failed: ${message}`);
  }
}

/** Clear the status cache. Useful for testing. */
export function clearStatusCache(): void {
  cache.clear();
}
