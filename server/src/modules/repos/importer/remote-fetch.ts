import { lookup } from 'node:dns/promises';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { statfs } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BadRequestError, ServiceUnavailableError } from '../../../shared/errors';

const MAX_REDIRECTS = 3;
const IMAGE_FIELDS = ['icon', 'logo', 'headerImage', 'imageCard', 'heroImage'] as const;

export interface SafeFetchOptions {
  timeoutMs: number;
  /** Block hosts that resolve to loopback / private / link-local addresses. */
  denyPrivate?: boolean;
  accept?: string;
  /** HTTP method. Defaults to GET. */
  method?: string;
  /** Request body. Re-sent on same-origin 307/308 redirects. */
  body?: RequestInit['body'];
  bodyFactory?: () => { body: RequestInit['body']; dispose: () => void | Promise<void> };
  signal?: AbortSignal;
  /** Extra request headers (e.g. authorization). Never sent cross-origin. */
  headers?: Record<string, string>;
}

/** Normalize and validate a repo base URL. */
export function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestError('Invalid repository URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestError('Repository URL must use http or https');
  }
  if (url.username || url.password) {
    throw new BadRequestError('Repository URL must not contain credentials');
  }
  if (url.search || url.hash) {
    throw new BadRequestError('Repository URL must not contain a query or hash');
  }

  return raw.replace(/\/+$/, '');
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // protocol assignments and TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // deprecated 6to4 relay
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast, reserved / broadcast
  return false;
}

/**
 * Extract the IPv4 address embedded in an IPv4-mapped (`::ffff:1.2.3.4`) or
 * hex (`::ffff:c0a8:1`) IPv6 address. Returns null for other forms.
 */
function embeddedIpv4(ip: string): string | null {
  const value = ip.toLowerCase();
  const dotted = value.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) return dotted[1] ?? null;

  const hex = value.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const high = Number.parseInt(hex[1]!, 16);
    const low = Number.parseInt(hex[2]!, 16);
    return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
  }

  return null;
}

function isPrivateIpv6(ip: string): boolean {
  const value = ip.toLowerCase();

  // IPv4-mapped and IPv4-compatible addresses delegate to the IPv4 rules.
  const mapped = embeddedIpv4(value);
  if (mapped) return isPrivateIpv4(mapped);
  if (value.startsWith('::') && value !== '::' && value !== '::1') {
    const rest = value.slice(2);
    if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(rest)) {
      const [highRaw, lowRaw] = rest.split(':') as [string, string];
      const high = Number.parseInt(highRaw, 16);
      const low = Number.parseInt(lowRaw, 16);
      const octets = [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff];
      if (octets.every((part) => part >= 0 && part <= 255)) {
        return isPrivateIpv4(octets.join('.'));
      }
    }
  }

  if (value === '::' || value === '::1') return true;
  if (value.startsWith('ff')) return true; // multicast
  if (value.startsWith('fe8') || value.startsWith('fe9') || value.startsWith('fea') || value.startsWith('feb')) {
    return true; // link-local fe80::/10
  }
  if (/^fe[c-f]/.test(value)) return true; // site-local fec0::/10
  if (value.startsWith('fc') || value.startsWith('fd')) return true; // ULA fc00::/7
  // Only global unicast is eligible; exclude special-use transition/documentation ranges.
  const [firstRaw, secondRaw] = value.split(':');
  const first = Number.parseInt(firstRaw ?? '', 16);
  const second = Number.parseInt(secondRaw || '0', 16);
  if (first < 0x2000 || first > 0x3fff || first === 0x2002 || first === 0x3fff) return true;
  if (first === 0x2001 && (second <= 0x1ff || second === 0xdb8)) return true;
  return false;
}

/** True for loopback, RFC1918, link-local, CGNAT, ULA, multicast, and reserved ranges. */
export function isPrivateAddress(ip: string): boolean {
  return ip.includes(':') ? isPrivateIpv6(ip) : isPrivateIpv4(ip);
}

export async function lookupRemoteAddresses(hostname: string, signal: AbortSignal) {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  return Promise.race([
    lookup(hostname.replace(/^\[|\]$/g, ''), { all: true, verbatim: true }), cancelled,
  ]).finally(() => signal.removeEventListener('abort', abort));
}

async function assertPublicHost(hostname: string, signal: AbortSignal): Promise<void> {
  const addresses = await lookupRemoteAddresses(hostname, signal);
  for (const address of addresses) {
    if (isPrivateAddress(address.address)) {
      throw new BadRequestError('Repository host resolves to a private or reserved address');
    }
  }
}

/**
 * fetch with a hard timeout, manual redirect following (each hop re-validated),
 * and optional private-address blocking.
 */
export async function safeFetch(url: string, opts: SafeFetchOptions): Promise<Response> {
  let current = url;
  let method = opts.method ?? 'GET';
  let body = opts.body;
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.accept) headers.accept = opts.accept;
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(current);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new BadRequestError('Remote URL must use HTTP(S) without credentials');
    }
    signal.throwIfAborted();
    if (opts.denyPrivate) {
      await assertPublicHost(parsed.hostname, signal);
    }

    const attempt = method === 'GET' || method === 'HEAD' ? undefined : opts.bodyFactory?.();
    let response: Response;
    try { response = await fetch(current, {
      method,
      redirect: 'manual',
      signal,
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      // GET/HEAD requests must not carry a body; fetch rejects one.
      body: method === 'GET' || method === 'HEAD' ? undefined : attempt?.body ?? body,
      duplex: 'half',
    } as RequestInit); }
    finally { await attempt?.dispose(); }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return response;

      // Release the socket before following the redirect.
      await response.body?.cancel().catch(() => {});

      if (hop === MAX_REDIRECTS) {
        throw new BadRequestError('Repository redirected too many times');
      }
      const next = new URL(location, current);

      // Never follow a cross-origin redirect while the request carries an
      // auth token: the target is untrusted and would receive the credential.
      // Credential-free reads (imports, lists, images) keep the previous
      // follow-redirect behavior so CDN/signing redirects still work.
      // Comparing against the current hop (not the original) closes the
      // repo -> evil -> repo token-replay gap.
      const hasAuthorization = Object.keys(headers).some(
        (name) => name.toLowerCase() === 'authorization',
      );
      if (next.origin !== parsed.origin && hasAuthorization) {
        throw new BadRequestError('Repository redirected to a different origin');
      }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new BadRequestError('Repository redirected to an unsupported protocol');
      }

      // 303, and 301/302 for non-GET/HEAD, converts the request to GET and
      // drops the body. 307/308 re-issue the original method and body.
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) &&
          method !== 'GET' &&
          method !== 'HEAD')
      ) {
        method = 'GET';
        body = undefined;
        delete headers['content-type'];
        delete headers['content-length'];
      }

      current = next.toString();
      continue;
    }

    return response;
  }

  throw new BadRequestError('Repository redirected too many times');
}

/**
 * Read and parse a JSON response. The body is consumed through a reader so the
 * size cap is enforced while streaming, not after buffering the whole payload.
 */
export async function readJsonWithLimit(response: Response, maxBytes: number): Promise<unknown> {
  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new BadRequestError('Repository response is too large');
  }
  if (!response.body) {
    throw new BadRequestError('Repository returned an empty response');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new BadRequestError('Repository response is too large');
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }

  const text = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new BadRequestError('Repository returned invalid JSON');
  }
}

export interface RepoDownloadProgress {
  receivedBytes: number;
  totalBytes: number | null;
  estimatedSeconds: number | null;
}

/** Stream a response body to disk, aborting once `maxBytes` is exceeded. */
export async function streamResponseToFile(
  response: Response,
  destination: string,
  maxBytes: number,
  progress?: {
    onProgress: (progress: RepoDownloadProgress) => void;
    listedBytes?: number;
  },
  options?: { signal?: AbortSignal; sourceLabel?: string; expected?: { sha256: string; size: number } },
): Promise<void> {
  const label = options?.sourceLabel ?? 'Repository';
  if (!response.body) {
    throw new BadRequestError(`${label} returned an empty response`);
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0');
  if (contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new BadRequestError(`${label} response exceeds the maximum allowed size`);
  }

  let written = 0;
  const hash = options?.expected ? createHash('sha256') : undefined;
  if (options?.expected && options.expected.size > maxBytes) {
    await response.body.cancel().catch(() => {});
    throw new BadRequestError(`${label} response exceeds the maximum allowed size`);
  }
  const disk = await statfs(path.dirname(destination));
  if (contentLength > disk.bavail * disk.bsize) {
    await response.body.cancel().catch(() => {});
    throw new ServiceUnavailableError(`Insufficient free disk space to download the ${label.toLowerCase()} archive`);
  }
  const encoding = response.headers.get('content-encoding');
  // The repository's archive size describes the ZIP itself, including when
  // the response is framed as chunked or encoded by a proxy.
  const archiveSize = Number(response.headers.get('x-archive-size'));
  const unencodedLength = !encoding || encoding.toLowerCase() === 'identity' ? contentLength : 0;
  // A listing may be stale, so its size is only a progress hint. Transfer
  // limits still use the actual response headers and bytes read.
  const total = [options?.expected?.size, archiveSize, unencodedLength, progress?.listedBytes].find(
    size => size !== undefined && Number.isSafeInteger(size) && size > 0 && size <= maxBytes,
  );
  const started = performance.now();
  let lastReport = started;
  function report(now: number) {
    const totalBytes = total !== undefined && total >= written ? total : null;
    progress?.onProgress({
      receivedBytes: written,
      totalBytes,
      estimatedSeconds: totalBytes !== null && written > 0 && now - started >= 1000
        ? Math.ceil(((totalBytes - written) / written) * ((now - started) / 1000))
        : null,
    });
    lastReport = now;
  }
  if (progress) report(started);
  const counter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    written += chunk.length;
    if (written > maxBytes || (options?.expected && written > options.expected.size)) {
      callback(new BadRequestError(`${label} response exceeds the maximum allowed size`));
      return;
    }
    hash?.update(chunk);
    if (progress) {
      const now = performance.now();
      if (now - lastReport >= 500) report(now);
    }
    callback(null, chunk);
  } });
  await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), counter,
    createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal: options?.signal });
  if (options?.expected && (written !== options.expected.size || hash!.digest('hex') !== options.expected.sha256)) {
    throw new BadRequestError(`${label} archive does not match the selected revision`);
  }
}

export interface RepoHealth {
  reachable: boolean;
  statusCode?: number;
  latencyMs: number;
  status?: string;
  error?: string;
}

export interface CheckRepoHealthOptions {
  denyPrivate?: boolean;
  timeoutMs?: number;
}

/** Probe a repo's /health endpoint. Never throws for network failures. */
export async function checkRepoHealth(
  baseUrl: string,
  opts: CheckRepoHealthOptions = {},
): Promise<RepoHealth> {
  const started = Date.now();
  try {
    const response = await safeFetch(`${baseUrl}/health`, {
      timeoutMs: opts.timeoutMs ?? 5000,
      denyPrivate: opts.denyPrivate,
    });
    let status: string | undefined;
    try {
      const body = (await readJsonWithLimit(response, 1_000_000)) as { status?: unknown };
      if (body && typeof body === 'object' && typeof body.status === 'string') {
        status = body.status;
      }
    } catch {
      // A reachable server with a non-JSON health body is still reachable.
    }
    return {
      reachable: response.ok,
      statusCode: response.status,
      latencyMs: Date.now() - started,
      status,
    };
  } catch (err) {
    return {
      reachable: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'Unknown error',
    };
  }
}

const REMOTE_IMAGE_PATTERN =
  /^https?:\/\/[^/]+\/games\/([A-Za-z0-9_-]{1,64})\/images\/([A-Za-z0-9._-]+)$/;

/**
 * Rewrite absolute repo image URLs into local proxy URLs so browsers never
 * depend on the repo's hostname being resolvable (e.g. Docker service names).
 */
export function rewriteRemoteImageUrls(
  payload: Record<string, unknown>,
  repoId: number,
  apiPrefix: string,
): Record<string, unknown> {
  const result = { ...payload };
  for (const field of IMAGE_FIELDS) {
    const value = result[field];
    if (typeof value !== 'string') continue;
    const match = REMOTE_IMAGE_PATTERN.exec(value);
    const gameId = match?.[1];
    const file = match?.[2];
    if (gameId !== undefined && file !== undefined) {
      result[field] = `${apiPrefix}/repos/${repoId}/games/${gameId}/images/${file}`;
    }
  }
  return result;
}

export function mimeTypeFor(filename: string): string {
  const ext = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return 'application/octet-stream';
  }
}
