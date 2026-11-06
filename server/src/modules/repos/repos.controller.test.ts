import { afterAll, describe, expect, it, mock } from 'bun:test';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import type { Request } from 'express';
import * as schema from '../../db/schema';
import { repos } from '../../db/schema';

// The controller imports the db singleton directly. Swap it for an isolated
// in-memory database (real schema, real migrations) so token handling can be
// exercised without touching the developer's database file.
const sqlite = new Database(':memory:');
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../db/migrations') });

mock.module('../../db/client', () => ({ db }));

const { createRepo, updateRepo } = await import('./repos.controller');

function repoRequest(body: Record<string, unknown>, id = 1): Request {
  return { params: { id: String(id) }, body } as unknown as Request;
}

async function storedToken(id: number): Promise<string | null> {
  const [row] = await db.select().from(repos).where(eq(repos.id, id)).limit(1);
  return row?.authToken ?? null;
}

describe('repos controller auth token handling', () => {
  afterAll(() => {
    sqlite.close();
  });

  it('stores a token on create and reports hasAuthToken without leaking it', async () => {
    const result = (await createRepo(
      repoRequest({
        name: 'With Token',
        baseUrl: 'https://with-token.example.com',
        authToken: 'secret-with',
      }),
    )) as Record<string, unknown>;

    expect(result.hasAuthToken).toBe(true);
    expect(result).not.toHaveProperty('authToken');
    expect(JSON.stringify(result)).not.toContain('secret-with');
    expect(await storedToken(Number(result.id))).toBe('secret-with');
  });

  it('stores null when no token is provided on create', async () => {
    const result = (await createRepo(
      repoRequest({ name: 'No Token', baseUrl: 'https://no-token.example.com' }),
    )) as Record<string, unknown>;

    expect(result.hasAuthToken).toBe(false);
    expect(await storedToken(Number(result.id))).toBeNull();
  });

  it('clears the stored token when authToken is null', async () => {
    const created = (await createRepo(
      repoRequest({
        name: 'Clear Token',
        baseUrl: 'https://clear-token.example.com',
        authToken: 'secret-clear',
      }),
    )) as Record<string, unknown>;
    const id = Number(created.id);

    const result = (await updateRepo(repoRequest({ authToken: null }, id))) as Record<
      string,
      unknown
    >;

    expect(result.hasAuthToken).toBe(false);
    expect(await storedToken(id)).toBeNull();
  });

  it('keeps the stored token when authToken is omitted', async () => {
    const created = (await createRepo(
      repoRequest({
        name: 'Keep Token',
        baseUrl: 'https://keep-token.example.com',
        authToken: 'secret-keep',
      }),
    )) as Record<string, unknown>;
    const id = Number(created.id);

    const result = (await updateRepo(repoRequest({ name: 'Renamed' }, id))) as Record<
      string,
      unknown
    >;

    expect(result.name).toBe('Renamed');
    expect(result.hasAuthToken).toBe(true);
    expect(await storedToken(id)).toBe('secret-keep');
  });

  it('replaces the stored token when a new one is provided', async () => {
    const created = (await createRepo(
      repoRequest({
        name: 'Replace Token',
        baseUrl: 'https://replace-token.example.com',
        authToken: 'old-secret',
      }),
    )) as Record<string, unknown>;
    const id = Number(created.id);

    const result = (await updateRepo(repoRequest({ authToken: 'new-secret' }, id))) as Record<
      string,
      unknown
    >;

    expect(result.hasAuthToken).toBe(true);
    expect(await storedToken(id)).toBe('new-secret');
  });

  it('does not clear the token on an empty update', async () => {
    const created = (await createRepo(
      repoRequest({
        name: 'Noop Token',
        baseUrl: 'https://noop-token.example.com',
        authToken: 'secret-noop',
      }),
    )) as Record<string, unknown>;
    const id = Number(created.id);

    const result = (await updateRepo(repoRequest({}, id))) as Record<string, unknown>;

    expect(result.hasAuthToken).toBe(true);
    expect(await storedToken(id)).toBe('secret-noop');
  });
});
