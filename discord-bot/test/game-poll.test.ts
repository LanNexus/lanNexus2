import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { listPublishedGames } from '../src/games';
import { ballotMessage, resultsMessage } from '../src/messages';
import { buildGamePolls } from '../src/native-polls';
import { PollStore } from '../src/polls';

test('loads the whole published catalog and lets people vote beyond the first Discord menu', async () => {
  const games = Array.from({ length: 126 }, (_, index) => ({
    id: String(index), name: `Game ${String(index + 1).padStart(3, '0')}`, status: 'Published',
    type: 'Custom', storedType: 'FPS',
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
    const publishedGames = await listPublishedGames(new URL('/api/v1/', server.url));
    expect(publishedGames).toEqual(games.map(({ name }) => ({ name, type: 'FPS', icon: null })));

    const store = new PollStore(db);
    const poll = store.create('guild', publishedGames.map(game => game.name), Date.now() + 60_000);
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

test('builds native multi-select polls by saved type without dropping games over the Discord limit', () => {
  const games = Array.from({ length: 11 }, (_, index) => ({
    name: `Game ${index + 1}`, type: index % 2 === 0 ? 'FPS' : 'fps',
  }));
  const icon = '/uploads/games/tactics.png';
  const polls = buildGamePolls(
    [...games, { name: 'Tactics', type: 'Strategy', icon }],
    2,
    new Map([[icon, 'game_tactics:123456789']]),
  );

  expect(polls.map(poll => poll.question.text)).toEqual([
    'What should we play? — FPS (1/2)',
    'What should we play? — FPS (2/2)',
    'What should we play? — Strategy',
  ]);
  expect(polls.slice(0, 2).flatMap(poll => poll.answers.map(answer => answer.text)))
    .toEqual(games.map(game => game.name));
  expect(polls.every(poll => poll.answers.length <= 10 && poll.duration === 2 && poll.allowMultiselect)).toBe(true);
  expect(polls[2]?.answers.map(answer => answer.text)).toEqual(['Tactics', 'Skip this category']);
  expect(polls[2]?.answers.map(answer => answer.emoji)).toEqual(['game_tactics:123456789', undefined]);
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
