import { Database } from 'bun:sqlite';

export interface Poll {
  id: string;
  guildId: string;
  closesAt: number;
  games: string[];
}

interface PollRow extends Omit<Poll, 'games'> {
  games: string;
}

export class PollStore {
  constructor(private readonly db: Database) {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS polls (
        id TEXT PRIMARY KEY,
        guildId TEXT NOT NULL,
        closesAt INTEGER NOT NULL,
        games TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS votes (
        pollId TEXT NOT NULL REFERENCES polls(id),
        userId TEXT NOT NULL,
        gameIndex INTEGER NOT NULL,
        PRIMARY KEY (pollId, userId)
      );
    `);
  }

  create(guildId: string, games: string[], closesAt: number): Poll {
    const id = crypto.randomUUID();
    this.db.query('INSERT INTO polls VALUES (?, ?, ?, ?)').run(id, guildId, closesAt, JSON.stringify(games));
    return { id, guildId, games, closesAt };
  }

  get(id: string, guildId: string): Poll | null {
    const row = this.db.query<PollRow, [string, string]>(
      'SELECT * FROM polls WHERE id = ? AND guildId = ?',
    ).get(id, guildId);
    return row && { ...row, games: JSON.parse(row.games) as string[] };
  }

  vote(poll: Poll, userId: string, gameIndex: number): boolean {
    if (!Number.isInteger(gameIndex) || gameIndex < 0 || gameIndex >= poll.games.length) return false;
    const result = this.db.query(`
      INSERT INTO votes (pollId, userId, gameIndex)
      SELECT id, ?, ? FROM polls WHERE id = ? AND closesAt > ?
      ON CONFLICT (pollId, userId) DO UPDATE SET gameIndex = excluded.gameIndex
    `).run(userId, gameIndex, poll.id, Date.now());
    return result.changes === 1;
  }

  results(poll: Poll) {
    const counts = this.db.query<{ gameIndex: number; votes: number }, [string]>(
      'SELECT gameIndex, COUNT(*) AS votes FROM votes WHERE pollId = ? GROUP BY gameIndex',
    ).all(poll.id);
    const byGame = new Map(counts.map(({ gameIndex, votes }) => [gameIndex, votes]));
    return poll.games.map((name, index) => ({ name, index, votes: byGame.get(index) ?? 0 }))
      .sort((a, b) => b.votes - a.votes);
  }
}
