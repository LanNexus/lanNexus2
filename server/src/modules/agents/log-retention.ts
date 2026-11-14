import { sql } from 'drizzle-orm';
import type { DB } from '@/db/client';
import { agentLogs, type NewAgentLog } from '@/db/schema';
import { ServiceUnavailableError } from '@/shared/errors';

// Fixed budgets shared by WebSocket ingestion and administrator REST appends.
export const AGENT_LOG_ROWS_PER_AGENT = 2_000;
export const AGENT_LOG_ROWS_GLOBAL = 20_000;
export const AGENT_LOG_MESSAGE_MAX = 10_000;
export const AGENT_LOG_INGESTION_PER_SECOND = 100;
export const AGENT_LOG_CLEANUP_INTERVAL_MS = 60_000;

export class LogIngestionLimiter {
  private timestamps: number[] = [];
  take(now = Date.now()): boolean {
    this.timestamps = this.timestamps.filter(timestamp => now - timestamp < 1_000);
    if (this.timestamps.length >= AGENT_LOG_INGESTION_PER_SECOND) return false;
    this.timestamps.push(now);
    return true;
  }
}

const globalIngestionLimiter = new LogIngestionLimiter();

/** Keep newest receipt IDs, not client-provided event times. Freed SQLite pages
 * are reusable; this bounds retained rows, not the entire database/WAL file size.
 */
export function pruneAgentLogs(database: DB): void {
  database.transaction(tx => {
    tx.run(sql`DELETE FROM agent_logs WHERE id IN (
      SELECT id FROM (SELECT id, row_number() OVER (
        PARTITION BY agent_id ORDER BY id DESC) AS position FROM agent_logs)
      WHERE position > ${AGENT_LOG_ROWS_PER_AGENT})`);
    tx.run(sql`DELETE FROM agent_logs WHERE id <= (
      SELECT id FROM agent_logs ORDER BY id DESC LIMIT 1 OFFSET ${AGENT_LOG_ROWS_GLOBAL})`);
  });
}

/** Insert and retention commit together, before a WebSocket acknowledgment. */
export function persistAgentLog(database: DB, input: NewAgentLog, limiter = globalIngestionLimiter) {
  if (!limiter.take()) throw new ServiceUnavailableError('Agent log ingestion limit reached; retry later');
  return database.transaction(tx => {
    const row = tx.insert(agentLogs).values({ ...input, message: input.message.slice(0, AGENT_LOG_MESSAGE_MAX) }).returning().get();
    if (!row) throw new Error('Agent log insert returned no row');
    tx.run(sql`DELETE FROM agent_logs WHERE agent_id = ${input.agentId} AND id <= (
      SELECT id FROM agent_logs WHERE agent_id = ${input.agentId}
      ORDER BY id DESC LIMIT 1 OFFSET ${AGENT_LOG_ROWS_PER_AGENT})`);
    tx.run(sql`DELETE FROM agent_logs WHERE id <= (
      SELECT id FROM agent_logs ORDER BY id DESC LIMIT 1 OFFSET ${AGENT_LOG_ROWS_GLOBAL})`);
    return row;
  });
}
