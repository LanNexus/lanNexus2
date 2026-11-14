import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { ServerClient } from '../src/api/server-client';
import { AgentLogger } from '../src/logger';
import type { AgentConfig, AgentState } from '../src/config';
import type { OutboxLog } from '../src/core/log-outbox';

// Exercise retry timing/backpressure deterministically without a 15-second sleep.
interface LogPumpHarness {
  socket: { readyState: number; bufferedAmount: number; send(message: string): void; close(): void };
  logTimer: ReturnType<typeof setInterval> | null;
  logSentAt: Map<string, number>;
  pumpLogs(): void;
  handleMessage(message: string): void;
}

async function withLogPump(run: (client: ServerClient, harness: LogPumpHarness, events: OutboxLog[]) => Promise<void>): Promise<void> {
  const dir = mkdtempSync('/tmp/opencode/log-pump-');
  const config: AgentConfig = { server: 'http://127.0.0.1:1', port: 3001, name: 'test', token: null,
    ip: '127.0.0.1', interval: 60_000, logLevel: 'info', dataDir: dir, root: dir };
  const logger = new AgentLogger({ dataDir: dir, console: false });
  const client = new ServerClient(config, logger, { serverUrl: config.server, token: 'test-token', agentId: 1, name: 'test' });
  const harness = client as unknown as LogPumpHarness;
  if (harness.logTimer !== null) clearInterval(harness.logTimer);
  harness.logTimer = null;
  const events: OutboxLog[] = [];
  harness.socket = { readyState: 1, bufferedAmount: 0, send: message => events.push(JSON.parse(message).payload), close() {} };
  try { await run(client, harness, events); }
  finally { client.close(); await logger.close(); rmSync(dir, { recursive: true, force: true }); }
}

it('retries missing acknowledgments with a stable ID, and accepts delayed/repeated acknowledgments', async () => {
  await withLogPump(async (client, harness, events) => {
    client.log('info', 'wait for persistence');
    harness.pumpLogs();
    expect(events.length).toBe(1);
    const original = events[0]!;
    harness.pumpLogs();
    expect(events.length).toBe(1); // No retry before the acknowledgment deadline.
    expect(await client.drainLogs(0)).toBe(false);
    harness.logSentAt.set(original.eventId, Date.now() - 15_001);
    harness.pumpLogs();
    expect(events).toEqual([original, original]);
    const ack = JSON.stringify({ type: 'agent:log:ack', payload: { eventId: original.eventId } });
    harness.handleMessage(ack);
    harness.handleMessage(ack);
    expect(await client.drainLogs(0)).toBe(true);
    harness.pumpLogs();
    expect(events.length).toBe(2);
  });
});

it('pauses at websocket backpressure and sends only one retained event per pump', async () => {
  await withLogPump(async (client, harness, events) => {
    client.log('debug', 'first');
    client.log('info', 'second');
    harness.socket.bufferedAmount = 64 * 1024 + 1;
    harness.pumpLogs();
    expect(events.length).toBe(0);
    expect(harness.logSentAt.size).toBe(0);
    expect(await client.drainLogs(0)).toBe(false);
    harness.socket.bufferedAmount = 0;
    harness.pumpLogs();
    expect(events.map(event => event.message)).toEqual(['first']);
    harness.pumpLogs();
    expect(events.map(event => event.message)).toEqual(['first', 'second']);
    harness.socket.readyState = 3;
    for (const event of events) harness.logSentAt.set(event.eventId, Date.now() - 15_001);
    harness.pumpLogs();
    expect(events.length).toBe(2);
  });
});

it('replays unacknowledged events after restart with original IDs, context and timestamp', async () => {
  const dir = mkdtempSync('/tmp/opencode/log-delivery-');
  const events: Record<string, unknown>[] = [];
  let acknowledge = false;
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      if (server.upgrade(request)) return;
      return new Response('upgrade required', { status: 400 });
    },
    websocket: {
      message(socket, raw) {
        const message = JSON.parse(String(raw));
        if (message.type !== 'agent:log') return;
        events.push(message.payload);
        if (acknowledge) socket.send(JSON.stringify({ type: 'agent:log:ack', payload: { eventId: message.payload.eventId } }));
      },
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  const config: AgentConfig = { server: base, port: 3001, name: 'test', token: null, ip: '127.0.0.1',
    interval: 60_000, logLevel: 'info', dataDir: dir, root: dir };
  const state: AgentState = { serverUrl: base, token: 'test-token', agentId: 1, name: 'test' };
  const logger = new AgentLogger({ dataDir: dir, console: false });
  let client = new ServerClient(config, logger, state);
  try {
    const timestamp = '2026-01-02T03:04:05.000Z';
    client.logEntry({ level: 'debug', message: 'failed', timestamp,
      line: `${timestamp} [DEBUG] failed {"stack":"Error: test"}` });
    client.connect();
    const deadline = Date.now() + 3000;
    while (events.length === 0 && Date.now() < deadline) await Bun.sleep(20);
    expect(events.length).toBe(1);
    expect(await client.drainLogs(50)).toBe(false);
    const original = events[0]!;
    expect(original.timestamp).toBe(timestamp);
    expect(original.message).toContain('Error: test');
    client.close();
    acknowledge = true;
    client = new ServerClient(config, logger, state);
    client.connect();
    expect(await client.drainLogs(3000)).toBe(true);
    expect(events[1]).toEqual(original);
  } finally {
    client.close();
    server.stop(true);
    await logger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
