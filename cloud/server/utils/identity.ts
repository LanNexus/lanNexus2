import { createError, getHeader, readRawBody, setHeader, type H3Event } from 'h3';
import type { ZodType, ZodTypeDef } from 'zod';
import type { Database } from 'bun:sqlite';
import { identitySecret } from '@lannexus/cloud-identity';
import { digest, openIdentityDb } from './identity-db';

let storage: Database | undefined;
let passwordOperations = 0;

export async function withPasswordSlot<T>(operation: () => Promise<T>) {
  if (passwordOperations >= 4) throw createError({ statusCode: 429, statusMessage: 'Too many account requests; try again' });
  passwordOperations++;
  try {
    return await operation();
  } finally {
    passwordOperations--;
  }
}

export function identityDb(event: H3Event) {
  const path = useRuntimeConfig(event).identityPath;
  if (!path) throw createError({ statusCode: 404, statusMessage: 'Cloud accounts are disabled' });
  return storage ??= openIdentityDb(path);
}

export async function identityBody<T>(event: H3Event, schema: ZodType<T, ZodTypeDef, unknown>, maxBytes = 4096) {
  if (getHeader(event, 'content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw createError({ statusCode: 415, statusMessage: 'Expected application/json' });
  }
  const length = getHeader(event, 'content-length');
  if (!length || !/^\d+$/.test(length) || getHeader(event, 'transfer-encoding')) {
    throw createError({ statusCode: 411, statusMessage: 'Content-Length required' });
  }
  if (Number(length) > maxBytes) throw createError({ statusCode: 413, statusMessage: 'Request too large' });
  try {
    const body = await readRawBody(event, false);
    if (body?.length === Number(length)) return schema.parse(JSON.parse(body.toString('utf8')));
  } catch {
    // Do not include raw request input or schema issues in the response.
  }
  throw createError({ statusCode: 400, statusMessage: 'Invalid account request' });
}

export function requireReplica(event: H3Event) {
  setHeader(event, 'Cache-Control', 'no-store');
  const db = identityDb(event);
  const parsed = identitySecret.safeParse(/^Bearer (\S+)$/i.exec(getHeader(event, 'authorization') ?? '')?.[1]);
  if (getHeader(event, 'origin') || !parsed.success) throw invalidReplica();
  const tokenHash = digest(parsed.data);
  const replica = db.query<{ id: string }, [string]>('SELECT id FROM replicas WHERE tokenHash = ?').get(tokenHash);
  if (!replica) throw invalidReplica();
  return { db, pair: replica.id, tokenHash };
}

const invalidReplica = () => createError({ statusCode: 401, statusMessage: 'Invalid LAN credentials' });
