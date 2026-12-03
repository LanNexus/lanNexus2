import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { listPublishedGameNames } from '../src/games';
import { ballotMessage, resultsMessage } from '../src/messages';
import { PollStore } from '../src/polls';

test('loads the whole published catalog and lets people vote beyond the first Discord menu', async () => {
  const games = Array.from({ length: 126 }, (_, index) => ({
    id: String(index), name: `Game ${String(index + 1).padStart(3, '0')}`, status: 'Published',
  }));
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const { pathname, searchParams } = new URL(request.url);
      expect(pathname).toBe('/api/v1/games');
      expect(searchParams.get('status')).toBe('Published');
      expect(searchParams.get('perPage')).toBe('100');
      const page = Number(searchParams.get('page'));
      return Response.json({
        items: games.slice((page - 1) * 100, page * 100),
        meta: { page, total: games.length, totalPages: 2 },
      });
    },
  });
  using db = new Database(':memory:');
  try {
    const names = await listPublishedGameNames(new URL('/api/v1/', server.url));
    expect(names).toEqual(games.map(game => game.name));

    const store = new PollStore(db);
    const poll = store.create('guild', names, Date.now() + 60_000);
    const firstPage = ballotMessage(poll, 0).components[0]?.toJSON().components[0];
    expect(firstPage).toHaveProperty('options', expect.arrayContaining([{ label: '25. Game 025', value: '24' }]));
    const lastPage = ballotMessage(poll, 5).components[0]?.toJSON().components[0];
    expect(lastPage).toHaveProperty('options', [{ label: '126. Game 126', value: '125' }]);

    expect(store.vote(poll, 'voter', 125)).toBe(true);
    expect(resultsMessage(store, poll, 0).embeds[0]?.toJSON().description).toStartWith('126. Game 126 — 1');
  } finally {
    await server.stop(true);
  }
});

test('changes a vote in place and preserves the tally after the deadline', () => {
  using db = new Database(':memory:');
  const store = new PollStore(db);
  const poll = store.create('guild', ['First', 'Second'], Date.now() + 60_000);
  expect(store.get(poll.id, 'other-guild')).toBeNull();
  expect(store.get(poll.id, 'guild')).toEqual(poll);
  expect(store.vote(poll, 'voter', 2)).toBe(false);
  expect(store.vote(poll, 'voter', 0)).toBe(true);
  expect(store.vote(poll, 'voter', 1)).toBe(true);
  expect(store.vote(poll, 'another-voter', 1)).toBe(true);

  db.query('UPDATE polls SET closesAt = ? WHERE id = ?').run(Date.now() - 1, poll.id);
  expect(store.vote(poll, 'voter', 0)).toBe(false);
  expect(store.results(poll)).toEqual([
    { name: 'Second', index: 1, votes: 2 },
    { name: 'First', index: 0, votes: 0 },
  ]);
});
