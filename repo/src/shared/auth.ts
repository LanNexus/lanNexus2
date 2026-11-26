import { createHash, timingSafeEqual } from 'node:crypto';
import type { Context, Next } from 'hono';
import { UnauthorizedError } from './errors';

/** SHA-256 both sides so `timingSafeEqual` always sees equal-length buffers. */
function hash(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function matchesHash(value: string, expectedHash: Buffer): boolean {
  return timingSafeEqual(hash(value), expectedHash);
}

/**
 * Extract the bearer token from an Authorization header. The scheme is
 * case-insensitive per RFC 7235; anything else yields null.
 */
function parseBearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/** Decode an HTTP Basic Authorization header into its credentials string. */
function parseBasic(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Basic\s+(.+)$/i.exec(header.trim());
  if (!match?.[1]) return null;
  try {
    const decoded = Buffer.from(match[1], 'base64').toString('utf8');
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Check Basic credentials against the configured token. The token may be
 * supplied as either the username or the password so operators can use any
 * browser prompt convention.
 */
export function basicCredentialsMatch(
  header: string | undefined,
  expectedHash: Buffer | null,
): boolean {
  if (!expectedHash) return true;
  const decoded = parseBasic(header);
  if (!decoded) return false;

  // Accept the token as the full credentials string, the username, or the
  // password, including tokens that themselves contain colons (checked at
  // both the first and last separator). Every candidate is hashed so the
  // comparison does not short-circuit on the first match.
  const candidates = new Set([decoded]);
  const first = decoded.indexOf(':');
  const last = decoded.lastIndexOf(':');
  for (const separator of [first, last]) {
    if (separator === -1) continue;
    candidates.add(decoded.slice(0, separator));
    candidates.add(decoded.slice(separator + 1));
  }

  let matched = false;
  for (const candidate of candidates) {
    const candidateMatches = candidate.length > 0 && matchesHash(candidate, expectedHash);
    matched = matched || candidateMatches;
  }
  return matched;
}

/**
 * Hono middleware enforcing `Authorization: Bearer <token>` on JSON write
 * routes. When no token is configured the middleware is a no-op so the
 * service stays backwards compatible.
 */
export function requireAuthToken(token: string | undefined) {
  const expected = token ? hash(token) : null;

  return async (c: Context, next: Next) => {
    if (!expected) {
      await next();
      return;
    }

    const presented = parseBearer(c.req.header('authorization'));
    if (!presented || !timingSafeEqual(hash(presented), expected)) {
      throw new UnauthorizedError('Invalid or missing auth token');
    }

    await next();
  };
}

/**
 * Hono middleware protecting the server-rendered admin surface with HTTP
 * Basic auth against the same configured token. Browsers cache the
 * credentials per origin, so the admin form's same-origin POST is
 * authenticated automatically. When no token is configured the middleware
 * is a no-op (open LAN service).
 */
export function requireAdminBasic(token: string | undefined) {
  const expectedHash = token ? hash(token) : null;

  return async (c: Context, next: Next) => {
    if (basicCredentialsMatch(c.req.header('authorization'), expectedHash)) {
      await next();
      return;
    }

    return c.body('Authentication required', 401, {
      'Content-Type': 'text/plain; charset=utf-8',
      'WWW-Authenticate': 'Basic realm="lanNexus2 Repo admin"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
  };
}
