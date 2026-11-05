import type { Context } from 'hono';
import { isIP } from 'node:net';
import { ForbiddenError } from './errors';

/**
 * Normalize a host header value for comparison: lowercase, drop one trailing
 * dot, and omit an explicit default HTTP(S) port.
 */
function normalizeHost(value: string): string {
  const trimmed = value.trim().toLowerCase();
  try {
    const url = new URL(trimmed.includes('://') ? trimmed : `http://${trimmed}`);
    if (url.port === '80' || url.port === '443') url.port = '';
    let host = url.host.toLowerCase();
    if (host.endsWith('.')) host = host.slice(0, -1);
    return host;
  } catch {
    let host = trimmed;
    if (host.endsWith('.')) host = host.slice(0, -1);
    return host;
  }
}

/** Loopback, private, link-local, or mDNS `.local` host. */
function isLanHost(host: string): boolean {
  const normalized = normalizeHost(host);

  let hostname = normalized;
  try {
    hostname = new URL(`http://${normalized}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (hostname.endsWith('.')) hostname = hostname.slice(0, -1);

  if (hostname === 'localhost' || hostname.endsWith('.local')) return true;

  const bare = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
  const version = isIP(bare);

  if (version === 4) {
    const parts = bare.split('.').map(Number);
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }

  if (version === 6) {
    const lower = bare.toLowerCase();
    return (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    );
  }

  return false;
}

/**
 * Reject cross-origin browser submissions to mutating endpoints.
 *
 * Requests without an Origin header (non-browser clients such as curl) are
 * allowed. When Origin is present the Host header must be present, its host
 * must match the Origin host, and it must equal the service's configured public
 * host or be a loopback/private/LAN address (so direct LAN access still works).
 *
 * This blocks ordinary cross-site form posts and DNS-rebinding attacks that
 * point a public name at the service. It is not a substitute for
 * authentication: any non-browser client that can reach the service is allowed.
 */
export function assertSameOrigin(c: Context, expectedHost?: string): void {
  const origin = c.req.header('origin');
  if (!origin) return;

  const hostHeader = c.req.header('host');
  if (!hostHeader) throw new ForbiddenError('Cross-origin request rejected');

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new ForbiddenError('Cross-origin request rejected');
  }

  const requestHost = normalizeHost(hostHeader);
  if (normalizeHost(originHost) !== requestHost) {
    throw new ForbiddenError('Cross-origin request rejected');
  }

  if (expectedHost) {
    const expected = normalizeHost(expectedHost);
    if (requestHost !== expected && !isLanHost(requestHost)) {
      throw new ForbiddenError('Cross-origin request rejected');
    }
  }
}
