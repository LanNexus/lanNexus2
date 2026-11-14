import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import * as schema from '@/db/schema';
import { AGENT_LOG_ROWS_PER_AGENT, AGENT_LOG_ROWS_GLOBAL, AGENT_LOG_INGESTION_PER_SECOND,
  LogIngestionLimiter, persistAgentLog, pruneAgentLogs } from './log-retention';

function fixture() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`CREATE TABLE agent_logs (id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id INTEGER NOT NULL, timestamp INTEGER NOT NULL, level TEXT NOT NULL,
    message TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX test_agent_logs_agent_idx ON agent_logs(agent_id);`);
  const db = drizzle(sqlite, { schema });
  const seed = sqlite.prepare('INSERT INTO agent_logs(agent_id,timestamp,level,message,created_at) VALUES(?,100,\'info\',\'old\',100)');
  const seedRows = (agentId: number, count: number) => sqlite.transaction(() => {
    for (let index = 0; index < count; index++) seed.run(agentId);
  })();
  const count = (agentId?: number) => (agentId === undefined
    ? sqlite.query('SELECT count(*) AS count FROM agent_logs').get()
    : sqlite.query('SELECT count(*) AS count FROM agent_logs WHERE agent_id = ?').get(agentId)) as { count: number };
  return { sqlite, db, seedRows, count };
}

describe('central agent log storage budgets', () => {
  it('commits REST/WS shared inserts with per-agent and global retention by receipt ID', () => {
    const { sqlite, db, seedRows, count } = fixture();
    try {
      for (let agent = 1; agent <= 10; agent++) seedRows(agent, AGENT_LOG_ROWS_PER_AGENT);
      const row = persistAgentLog(db, { agentId: 1, message: 'x'.repeat(12_000), level: 'debug', timestamp: new Date(0) }, new LogIngestionLimiter());
      expect(row.message.length).toBe(10_000);
      expect(count(1).count).toBe(AGENT_LOG_ROWS_PER_AGENT);
      expect(count().count).toBe(AGENT_LOG_ROWS_GLOBAL);
      expect(sqlite.query('SELECT id FROM agent_logs WHERE id = ?').get(row.id)).not.toBeNull();
      expect(sqlite.query('SELECT id FROM agent_logs WHERE id = 1').get()).toBeNull();
      // A different agent cannot exceed the global budget either.
      persistAgentLog(db, { agentId: 11, message: 'latest' }, new LogIngestionLimiter());
      expect(count().count).toBe(AGENT_LOG_ROWS_GLOBAL);
    } finally { sqlite.close(); }
  });

  it('periodic cleanup trims inactive/historical agents as well as the global backlog', () => {
    const { sqlite, db, seedRows, count } = fixture();
    try {
      seedRows(1, AGENT_LOG_ROWS_PER_AGENT + 500);
      for (let agent = 2; agent <= 12; agent++) seedRows(agent, 1900);
      pruneAgentLogs(db);
      expect(count().count).toBe(AGENT_LOG_ROWS_GLOBAL);
      for (let agent = 1; agent <= 12; agent++) expect(count(agent).count).toBeLessThanOrEqual(AGENT_LOG_ROWS_PER_AGENT);
      const newest = sqlite.query('SELECT max(id) AS id FROM agent_logs').get();
      pruneAgentLogs(db);
      expect(count().count).toBe(AGENT_LOG_ROWS_GLOBAL);
      expect(sqlite.query('SELECT max(id) AS id FROM agent_logs').get()).toEqual(newest);
    } finally { sqlite.close(); }
  });

  it('caps ingestion across different agents and leaves rejected events unpersisted', () => {
    const { sqlite, db, count } = fixture();
    try {
      const limiter = new LogIngestionLimiter();
      for (let agentId = 1; agentId <= AGENT_LOG_INGESTION_PER_SECOND; agentId++) {
        persistAgentLog(db, { agentId, message: 'accepted' }, limiter);
      }
      expect(() => persistAgentLog(db, { agentId: 999, message: 'retry later' }, limiter)).toThrow('ingestion limit');
      expect(count().count).toBe(100);
      expect(count(999).count).toBe(0);
    } finally { sqlite.close(); }
  });

  it('uses a rolling global second, not a burstable fixed-window counter', () => {
    const limiter = new LogIngestionLimiter();
    for (let index = 0; index < 100; index++) expect(limiter.take(500)).toBe(true);
    expect(limiter.take(1000)).toBe(false);
    expect(limiter.take(1499)).toBe(false);
    expect(limiter.take(1500)).toBe(true);
  });
});
