import { createHash, timingSafeEqual } from 'node:crypto';
import type { Context, Next } from 'hono';
import { UnauthorizedError } from './errors';

/** SHA-256 both sides so `timingSafeEqual` always sees equal-length buffers. */
function hash(value: string): Buffer {
  return createHash('sha256').update(value).digest();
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

/**
 * Hono middleware enforcing `Authorization: Bearer <token>` on write routes.
 *
 * When no token is configured the middleware is a no-op so the service stays
 * backwards compatible. When configured, missing headers, wrong schemes, and
 * bad tokens all produce the same 401 so the endpoint is not an oracle.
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
