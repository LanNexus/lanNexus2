import type { Context } from 'hono';
import { isIP } from 'node:net';
import { ForbiddenError } from './errors';

/**
 * Normalize a host value for comparison: lowercase, strip one trailing dot
 * from the hostname, and drop the port when it is the scheme's default. The
 * scheme matters because URL serialization omits default ports in Origin while
 * a Host header may still carry them explicitly.
 */
function normalizeHost(value: string, scheme?: string): string {
  const trimmed = value.trim().toLowerCase();
  try {
    const url = new URL(trimmed.includes('://') ? trimmed : `http://${trimmed}`);
    const defaultPort = scheme === 'https:' ? '443' : scheme === 'http:' ? '80' : undefined;
    let hostname = url.hostname.toLowerCase();
    if (hostname.endsWith('.')) hostname = hostname.slice(0, -1);
    return url.port && url.port !== defaultPort ? `${hostname}:${url.port}` : hostname;
  } catch {
    let host = trimmed;
    if (host.endsWith('.')) host = host.slice(0, -1);
    return host;
  }
}

/** Normalize a full URL using its own scheme for default-port handling. */
function normalizeUrl(value: string): string {
  const trimmed = value.trim().toLowerCase();
  try {
    const url = new URL(trimmed);
    return normalizeHost(url.host, url.protocol);
  } catch {
    return normalizeHost(trimmed);
  }
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    // Carrier-grade NAT
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** Loopback, private, link-local, CGNAT, or mDNS `.local` host. */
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
  const lower = bare.toLowerCase();

  // IPv4-mapped IPv6 (::ffff:127.0.0.1, ::ffff:192.168.1.1, ...).
  if (lower.startsWith('::ffff:')) {
    return isPrivateIPv4(lower.slice('::ffff:'.length));
  }

  const version = isIP(bare);
  if (version === 4) return isPrivateIPv4(bare);

  if (version === 6) {
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    // fe80::/10 link-local
    const first = Number.parseInt(bare.split(':')[0] ?? '', 16);
    if (!Number.isNaN(first) && (first & 0xffc0) === 0xfe80) return true;
    return false;
  }

  return false;
}

/**
 * Reject cross-origin browser submissions to mutating endpoints.
 *
 * Requests without an Origin header (non-browser clients such as curl) are
 * allowed. When Origin is present the Host header must be present, its host
 * must match the Origin host, and it must equal the service's configured public
 * host or be a loopback/private/link-local/`.local` address (so direct LAN
 * access still works).
 *
 * This blocks ordinary cross-site form posts and DNS-rebinding attacks that
 * point an attacker-controlled public name at the service. It is not a
 * substitute for authentication: any non-browser client that can reach the
 * service is allowed.
 */
export function assertSameOrigin(c: Context, expectedHost?: string): void {
  const origin = c.req.header('origin');
  if (!origin) return;

  const hostHeader = c.req.header('host');
  if (!hostHeader) throw new ForbiddenError('Cross-origin request rejected');

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new ForbiddenError('Cross-origin request rejected');
  }

  const requestHost = normalizeHost(hostHeader, originUrl.protocol);
  if (normalizeUrl(origin) !== requestHost) {
    throw new ForbiddenError('Cross-origin request rejected');
  }

  if (expectedHost) {
    const expected = normalizeUrl(expectedHost);
    if (requestHost !== expected && !isLanHost(requestHost)) {
      throw new ForbiddenError('Cross-origin request rejected');
    }
  }
}
