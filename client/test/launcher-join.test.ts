import { expect, test } from 'bun:test';
import { serverJoinUrl } from '../src/utils/launcher-join';

const identity = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const server = { id: 12, gameId: 'game-123', status: 'running' };

test('join link contains only the game and server identities', () => {
  expect(serverJoinUrl(server, 12, identity, true)).toBe(`lannexus://join?game=game-123&server=${identity}&gameServer=12`);
});

test('join link rejects stale, unauthenticated, stopped, or malformed selections', () => {
  expect(serverJoinUrl(server, 13, identity, true)).toBeNull();
  expect(serverJoinUrl(server, 12, identity, false)).toBeNull();
  expect(serverJoinUrl({ ...server, status: 'stopped' }, 12, identity, true)).toBeNull();
  expect(serverJoinUrl(server, 12, 'invalid', true)).toBeNull();
  expect(serverJoinUrl({ ...server, id: Number.MAX_SAFE_INTEGER + 1 }, Number.MAX_SAFE_INTEGER + 1, identity, true)).toBeNull();
});