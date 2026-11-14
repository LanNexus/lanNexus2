import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { protectDataDirectory } from './platform';
import { join } from 'node:path';
import type { LogLevel } from '../config';

export interface OutboxLog {
  eventId: string;
  level: LogLevel;
  message: string;
  timestamp: string;
}

/** Bounded, synchronous durable storage. One directory must have one agent writer.
 * Retains at most 10,000 events / 16 MiB of JSON; oldest entries are evicted.
 * SQLite DELETE journaling and a 32 MiB page ceiling bound disk usage (plus journal).
 */
export class LogOutbox {
  private readonly db: Database;
  private lastWarning = 0;
  constructor(dataDir: string, server: string, private readonly warn: (message: string) => void = console.error,
    private readonly maxEvents = 10_000, private readonly maxBytes = 16 * 1024 * 1024) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    protectDataDirectory(dataDir);
    // Never replay one server's logs to a different server.
    const scope = new Bun.CryptoHasher('sha256').update(server).digest('hex').slice(0, 16);
    const path = join(dataDir, `log-outbox-${scope}.sqlite`);
    this.db = new Database(path, { create: true });
    chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      PRAGMA max_page_count=8192;
      CREATE TABLE IF NOT EXISTS logs (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, json TEXT NOT NULL, bytes INTEGER NOT NULL);`);
  }

  append(level: LogLevel, message: string, timestamp: string): void {
    try {
      const parsedTime = new Date(timestamp);
      timestamp = Number.isFinite(parsedTime.getTime()) ? parsedTime.toISOString() : new Date().toISOString();
      const event: OutboxLog = { eventId: crypto.randomUUID(), level, message: message || '[empty log]', timestamp };
      const limit = Math.min(9000, this.maxBytes);
      let json = JSON.stringify(event);
      // Bound serialized JSON, not raw UTF-8: control characters can expand 6x.
      if (Buffer.byteLength(json) > limit) {
        let low = 0;
        let high = Math.min(event.message.length, limit);
        const original = event.message;
        const render = (length: number): string => JSON.stringify({ ...event, message: original.slice(0, length) + ' [truncated]' });
        while (low < high) {
          const mid = Math.ceil((low + high) / 2);
          if (Buffer.byteLength(render(mid)) <= limit) low = mid;
          else high = mid - 1;
        }
        json = render(low);
        if (Buffer.byteLength(json) > limit) throw new Error('Log retention byte budget is too small');
        this.warning('Serialized log event exceeded its byte budget and was truncated');
      }
      const bytes = Buffer.byteLength(json);
      let dropped = 0;
      this.db.transaction(() => {
        const size = this.db.query('SELECT count(*) AS count, coalesce(sum(bytes),0) AS bytes FROM logs').get() as { count: number; bytes: number };
        while (size.count > 0 && (size.count >= this.maxEvents || size.bytes + bytes > this.maxBytes)) {
          const oldest = this.db.query('SELECT seq, bytes FROM logs ORDER BY seq LIMIT 1').get() as { seq: number; bytes: number };
          this.db.query('DELETE FROM logs WHERE seq = ?').run(oldest.seq);
          size.count--; size.bytes -= oldest.bytes; dropped++;
        }
      })();
      // Evictions must commit separately: SQLITE_FULL rolls back the insert's
      // transaction, which would otherwise also undo the space reclamation.
      for (;;) {
        try {
          this.db.query('INSERT INTO logs(id,json,bytes) VALUES(?,?,?)').run(event.eventId, json, bytes);
          break;
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || error.code !== 'SQLITE_FULL') throw error;
          // JSON budgets do not account for B-tree/index pages or fragmentation.
          // Free a bounded batch and retry, including when below the JSON budget.
          const result = this.db.query('DELETE FROM logs WHERE seq IN (SELECT seq FROM logs ORDER BY seq LIMIT 64)').run();
          if (result.changes === 0) throw error;
          dropped += result.changes;
          this.warning(`Log outbox disk capacity reached; evicted ${result.changes} oldest event(s)`);
        }
      }
      if (dropped) this.warning(`Log outbox retention exceeded; evicted ${dropped} oldest event(s)`);
    } catch {
      this.warning('Log outbox persistence failed; this event was not retained (check disk space/permissions)');
    }
  }

  peek(limit = 100): OutboxLog[] {
    return (this.db.query('SELECT json FROM logs ORDER BY seq LIMIT ?').all(limit) as { json: string }[])
      .map(row => JSON.parse(row.json) as OutboxLog);
  }
  acknowledge(eventId: string): void { this.db.query('DELETE FROM logs WHERE id = ?').run(eventId); }
  get count(): number { return (this.db.query('SELECT count(*) AS count FROM logs').get() as { count: number }).count; }
  close(): void { this.db.close(); }
  private warning(message: string): void {
    if (Date.now() - this.lastWarning < 10_000) return;
    this.lastWarning = Date.now();
    // Deliberately bypass the forwarding sink to avoid recursive outbox failures.
    this.warn(`[WARN] ${message}; bounded logging is not lossless`);
  }
}
