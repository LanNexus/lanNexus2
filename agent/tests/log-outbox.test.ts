import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LogOutbox } from '../src/core/log-outbox';

describe('LogOutbox', () => {
  it('retains stable IDs and event times over restart, deleting only acknowledged events', () => {
    const dir = mkdtempSync('/tmp/opencode/log-outbox-');
    try {
      let outbox = new LogOutbox(dir, 'http://server');
      outbox.append('debug', 'message', '2026-01-01T00:00:00.000Z');
      const event = outbox.peek()[0]!;
      expect(outbox.peek()[0]).toEqual(event);
      outbox.close();
      outbox = new LogOutbox(dir, 'http://server');
      expect(outbox.peek()[0]).toEqual(event);
      outbox.acknowledge('unknown');
      expect(outbox.count).toBe(1);
      outbox.acknowledge(event.eventId);
      expect(outbox.count).toBe(0);
      outbox.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('bounds retention with an explicit warning and isolates servers', () => {
    const dir = mkdtempSync('/tmp/opencode/log-outbox-');
    try {
      const warnings: string[] = [];
      const outbox = new LogOutbox(dir, 'http://one', message => warnings.push(message), 2, 4096);
      for (const message of ['first', 'second', 'third']) outbox.append('info', message, new Date().toISOString());
      expect(outbox.peek().map(event => event.message)).toEqual(['second', 'third']);
      expect(warnings[0]).toContain('evicted');
      const other = new LogOutbox(dir, 'http://two');
      expect(other.count).toBe(0);
      other.close();
      outbox.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('bounds multibyte event bytes and warns about truncation', () => {
    const dir = mkdtempSync('/tmp/opencode/log-outbox-');
    try {
      const warnings: string[] = [];
      const outbox = new LogOutbox(dir, 'http://server', message => warnings.push(message));
      outbox.append('warn', '界'.repeat(10_000), new Date().toISOString());
      expect(Buffer.byteLength(outbox.peek()[0]!.message)).toBeLessThan(9000);
      expect(Buffer.byteLength(JSON.stringify(outbox.peek()[0]))).toBeLessThanOrEqual(9000);
      expect(warnings[0]).toContain('truncated');
      outbox.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('bounds escaped JSON and timestamp metadata, not just message bytes', () => {
    const dir = mkdtempSync('/tmp/opencode/log-outbox-');
    const outbox = new LogOutbox(dir, 'http://server', () => {});
    try {
      for (const message of ['\u0000'.repeat(9000), '\\"\n'.repeat(4000)]) {
        outbox.append('info', message, 'invalid'.repeat(9000));
      }
      for (const event of outbox.peek()) {
        expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThanOrEqual(9000);
        expect(event.message).toEndWith(' [truncated]');
        expect(Number.isFinite(Date.parse(event.timestamp))).toBe(true);
      }
    } finally { outbox.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps accepting roughly 2 KiB events beyond the real SQLite page ceiling', () => {
    const dir = mkdtempSync('/tmp/opencode/log-outbox-capacity-');
    const warnings: string[] = [];
    let outbox = new LogOutbox(dir, 'http://server', message => warnings.push(message));
    try {
      const timestamp = '2026-01-01T00:00:00.000Z';
      // Seed most of a genuine production-sized database in one transaction;
      // thousands of individual FULL fsyncs would dominate this regression.
      outbox.close();
      const database = readdirSync(dir).find(name => name.endsWith('.sqlite'))!;
      const seed = new Database(join(dir, database));
      try {
        const insert = seed.query('INSERT INTO logs(id,json,bytes) VALUES(?,?,?)');
        seed.transaction(() => {
          for (let index = 0; index < 7950; index++) {
            const event = { eventId: crypto.randomUUID(), level: 'info',
              message: `${String(index).padStart(5, '0')}:${'x'.repeat(1900)}`, timestamp };
            const json = JSON.stringify(event);
            insert.run(event.eventId, json, Buffer.byteLength(json));
          }
        })();
      } finally { seed.close(); }
      expect(statSync(join(dir, database)).size).toBeLessThanOrEqual(32 * 1024 * 1024);
      outbox = new LogOutbox(dir, 'http://server', message => warnings.push(message));
      for (let index = 7950; index < 8206; index++) {
        outbox.append('info', `${String(index).padStart(5, '0')}:${'x'.repeat(1900)}`, timestamp);
      }
      const retained = outbox.peek(10_000);
      expect(retained.at(-1)!.message).toStartWith('08205:');
      expect(retained[0]!.message).not.toStartWith('00000:');
      expect(retained.length).toBeLessThan(10_000);
      expect(retained.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event)), 0)).toBeLessThanOrEqual(16 * 1024 * 1024);
      expect(warnings.some(message => message.includes('disk capacity reached'))).toBe(true);
      expect(warnings.some(message => message.includes('persistence failed'))).toBe(false);
      expect(statSync(join(dir, database)).size).toBeLessThanOrEqual(32 * 1024 * 1024);
      // More writes after repeated full/eviction cycles must remain live.
      outbox.append('error', 'still accepting logs', timestamp);
      expect(outbox.peek(10_000).at(-1)!.message).toBe('still accepting logs');
    } finally { outbox.close(); rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});
