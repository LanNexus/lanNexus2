import { describe, expect, it } from 'bun:test';
import type { Repo } from '../../db/schema';
import { RepoResource } from './repos.resource';

function makeRepo(authToken: string | null): Repo {
  return {
    id: 1,
    name: 'Basement Repo',
    baseUrl: 'http://192.168.1.20:4000',
    authToken,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
  };
}

describe('RepoResource', () => {
  it('exposes hasAuthToken true when a token is stored', () => {
    const resource = RepoResource.make(makeRepo('super-secret'));
    expect(resource.hasAuthToken).toBe(true);
  });

  it('exposes hasAuthToken false when no token is stored', () => {
    const resource = RepoResource.make(makeRepo(null));
    expect(resource.hasAuthToken).toBe(false);
  });

  it('never serializes the raw auth token', () => {
    for (const authToken of ['super-secret', null]) {
      const resource = RepoResource.make(makeRepo(authToken));
      expect(resource).not.toHaveProperty('authToken');
      expect(JSON.stringify(resource)).not.toContain('super-secret');
    }
  });

  it('serializes the expected fields', () => {
    const resource = RepoResource.make(makeRepo(null));
    expect(resource).toEqual({
      id: 1,
      name: 'Basement Repo',
      baseUrl: 'http://192.168.1.20:4000',
      hasAuthToken: false,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    });
  });

  it('serializes collections without leaking tokens', () => {
    const items = RepoResource.collection([makeRepo('a'), makeRepo(null)]);
    expect(items).toHaveLength(2);
    expect(items[0]).not.toHaveProperty('authToken');
    expect(items[1]).not.toHaveProperty('authToken');
  });
});
