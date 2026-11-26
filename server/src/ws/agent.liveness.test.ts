import { describe, expect, it, test } from 'bun:test';
import type { Agent } from '@/db/schema';

// Real database imports stay isolated from other suites' module mocks and user data.
if (process.env.AGENT_LIVENESS_TEST_CHILD !== '1') {
  test('agent liveness: contact throttling, timeout sweep, socket skip', async () => {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, AGENT_LIVENESS_TEST_CHILD: '1', DATABASE_PATH: ':memory:', NODE_ENV: 'test' },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ code, output: code === 0 ? '' : stdout + stderr }).toEqual({ code: 0, output: '' });
  }, 20_000);
} else {
  const { EventEmitter } = await import('node:events');
  const { eq } = await import('drizzle-orm');
  const { WebSocket } = await import('ws');
  const { env } = await import('@/config');
  const { hashToken } = await import('@/auth/crypto');
  const { db } = await import('@/db/client');
  const { agents } = await import('@/db/schema');
  const {
    findTimedOutAgents,
    noteAgentContact,
    sweepTimedOutAgents,
    closeAgentSockets,
    initAgentWebSocketServer,
  } = await import('./agent');

  const TIMEOUT = env.AGENT_HEARTBEAT_TIMEOUT_MS;
  // A "fresh" contact is well inside any configured timeout, even a tiny one.
  const FRESH = Math.max(1, Math.floor(TIMEOUT / 2));
  // Whole-second timestamps survive the seconds-precision timestamp columns
  // exactly, so lastSeen/updatedAt read back with identical getTime() values.
  const T0 = 1_700_000_000_000;
  const SWEEP_BASE = 1_800_000_000_000;

  // noteAgentContact/markAgentOffline run their DB work in fire-and-forget
  // promise chains over the synchronous SQLite driver; one macrotask turn
  // flushes them with a wide margin.
  const flushDb = (): Promise<void> => Bun.sleep(10);

  let agentCounter = 0;
  async function seedAgent(overrides: Partial<typeof agents.$inferInsert> = {}): Promise<Agent> {
    agentCounter += 1;
    const [row] = await db.insert(agents).values({
      name: `liveness-${agentCounter}`,
      os: 'linux',
      ip: '127.0.0.1',
      createdAt: new Date(T0),
      updatedAt: new Date(T0),
      ...overrides,
    }).returning();
    if (!row) throw new Error('Failed to seed agent');
    return row;
  }

  async function getAgent(id: number): Promise<Agent | undefined> {
    const [row] = await db.select().from(agents).where(eq(agents.id, id)).limit(1);
    return row;
  }

  async function mustGetAgent(id: number): Promise<Agent> {
    const row = await getAgent(id);
    if (!row) throw new Error(`Missing agent ${id}`);
    return row;
  }

  /** Minimal stand-in for a ws socket, driven manually via EventEmitter. */
  class FakeAgentSocket extends EventEmitter {
    readyState: number = WebSocket.OPEN;
    isAlive = false;
    agent?: unknown;
    sent: unknown[] = [];
    closedWith: { code?: number; reason?: string } | null = null;
    send(data: string): void { this.sent.push(JSON.parse(data)); }
    ping(): void { /* no-op */ }
    terminate(): void {
      this.readyState = WebSocket.CLOSED;
      this.emit('close');
    }
    close(code?: number, reason?: string): void {
      this.readyState = WebSocket.CLOSED;
      this.closedWith = { code, reason };
      this.emit('close');
    }
  }

  describe('findTimedOutAgents', () => {
    const NOW = 1_900_000_000_000;

    it('returns an empty list for an empty roster', () => {
      expect(findTimedOutAgents([], new Map([[1, 0]]), NOW, TIMEOUT)).toEqual([]);
    });

    it('keeps an agent with fresh in-memory contact and no DB lastSeen', () => {
      const rows = [{ id: 1, lastSeen: null }];
      expect(findTimedOutAgents(rows, new Map([[1, NOW - FRESH]]), NOW, TIMEOUT)).toEqual([]);
    });

    it('keeps an agent whose fresh in-memory contact beats a stale DB lastSeen', () => {
      const rows = [{ id: 1, lastSeen: new Date(NOW - 10 * TIMEOUT) }];
      expect(findTimedOutAgents(rows, new Map([[1, NOW - FRESH]]), NOW, TIMEOUT)).toEqual([]);
    });

    it('keeps an agent whose fresh DB lastSeen beats a stale in-memory contact', () => {
      const rows = [{ id: 1, lastSeen: new Date(NOW - FRESH) }];
      expect(findTimedOutAgents(rows, new Map([[1, NOW - 10 * TIMEOUT]]), NOW, TIMEOUT)).toEqual([]);
    });

    it('times out an agent stale in both the map and the database', () => {
      const rows = [{ id: 1, lastSeen: new Date(NOW - 2 * TIMEOUT) }];
      expect(findTimedOutAgents(rows, new Map([[1, NOW - 3 * TIMEOUT]]), NOW, TIMEOUT)).toEqual([1]);
    });

    it('times out an agent with null lastSeen and no in-memory contact', () => {
      expect(findTimedOutAgents([{ id: 7, lastSeen: null }], new Map(), NOW, TIMEOUT)).toEqual([7]);
    });

    it('keeps an agent exactly at the timeout boundary (strict comparison)', () => {
      const rows = [{ id: 1, lastSeen: new Date(NOW - TIMEOUT) }];
      expect(findTimedOutAgents(rows, new Map(), NOW, TIMEOUT)).toEqual([]);
    });

    it('times out an agent one millisecond past the timeout', () => {
      const rows = [{ id: 1, lastSeen: new Date(NOW - TIMEOUT - 1) }];
      expect(findTimedOutAgents(rows, new Map(), NOW, TIMEOUT)).toEqual([1]);
    });
  });

  describe('noteAgentContact', () => {
    it('persists lastSeen on first contact and throttles rewrites within 30s', async () => {
      const agent = await seedAgent({ status: 'online' });

      noteAgentContact(agent.id, T0);
      await flushDb();
      expect((await mustGetAgent(agent.id)).lastSeen?.getTime()).toBe(T0);

      // 1s later: recorded in memory, but the DB row is not rewritten.
      noteAgentContact(agent.id, T0 + 1_000);
      await flushDb();
      expect((await mustGetAgent(agent.id)).lastSeen?.getTime()).toBe(T0);

      // 31s after the first persist: past the throttle interval, persists again.
      noteAgentContact(agent.id, T0 + 31_000);
      await flushDb();
      expect((await mustGetAgent(agent.id)).lastSeen?.getTime()).toBe(T0 + 31_000);

      // The throttle stamp moved with the second persist: 1s later is throttled again.
      noteAgentContact(agent.id, T0 + 32_000);
      await flushDb();
      expect((await mustGetAgent(agent.id)).lastSeen?.getTime()).toBe(T0 + 31_000);
    });

    it('persists again exactly at the 30s throttle boundary', async () => {
      const agent = await seedAgent({ status: 'online' });
      noteAgentContact(agent.id, T0);
      await flushDb();
      noteAgentContact(agent.id, T0 + 30_000);
      await flushDb();
      expect((await mustGetAgent(agent.id)).lastSeen?.getTime()).toBe(T0 + 30_000);
    });

    it('revives an offline agent: sets status online and updates lastSeen', async () => {
      const agent = await seedAgent({ status: 'offline', lastSeen: new Date(T0 - 100_000) });
      noteAgentContact(agent.id, T0);
      await flushDb();
      const row = await mustGetAgent(agent.id);
      expect(row.status).toBe('online');
      expect(row.lastSeen?.getTime()).toBe(T0);
    });

    it('does nothing for a missing agent', async () => {
      noteAgentContact(987_654_321, T0);
      await flushDb();
      expect(await getAgent(987_654_321)).toBeUndefined();
    });
  });

  describe('sweepTimedOutAgents', () => {
    it('marks a stale online agent offline and keeps a fresh online agent online', async () => {
      const sweepNow = SWEEP_BASE + TIMEOUT + 1_000;
      const stale = await seedAgent({ status: 'online', lastSeen: new Date(SWEEP_BASE) });
      const fresh = await seedAgent({ status: 'online', lastSeen: new Date(sweepNow - FRESH) });

      await sweepTimedOutAgents(sweepNow);
      await flushDb();

      expect((await mustGetAgent(stale.id)).status).toBe('offline');
      expect((await mustGetAgent(fresh.id)).status).toBe('online');
    });

    it('clears the swept agent from both liveness maps', async () => {
      const sweepNow = SWEEP_BASE + TIMEOUT + 1_000;
      const agent = await seedAgent({ status: 'online', lastSeen: new Date(SWEEP_BASE) });

      // Stamp both liveness maps with a stale contact: the row times out below
      // and the persist throttle stamp is SWEEP_BASE.
      noteAgentContact(agent.id, SWEEP_BASE);
      await flushDb();

      await sweepTimedOutAgents(sweepNow);
      await flushDb();
      expect((await mustGetAgent(agent.id)).status).toBe('offline');

      // If the sweep left the throttle stamp behind, this contact (1s after
      // the stamped persist) would be swallowed by the throttle and the agent
      // would stay offline. Cleared maps let the persist through immediately,
      // reviving the agent.
      noteAgentContact(agent.id, SWEEP_BASE + 1_000);
      await flushDb();
      const row = await mustGetAgent(agent.id);
      expect(row.status).toBe('online');
      expect(row.lastSeen?.getTime()).toBe(SWEEP_BASE + 1_000);
    });

    it('leaves an already-offline agent untouched', async () => {
      const sweepNow = SWEEP_BASE + TIMEOUT + 1_000;
      const updatedAt = new Date(SWEEP_BASE - 10_000);
      const agent = await seedAgent({
        status: 'offline',
        lastSeen: new Date(SWEEP_BASE),
        updatedAt,
      });

      await sweepTimedOutAgents(sweepNow);
      await flushDb();

      const row = await mustGetAgent(agent.id);
      expect(row.status).toBe('offline');
      expect(row.lastSeen?.getTime()).toBe(SWEEP_BASE);
      expect(row.updatedAt.getTime()).toBe(updatedAt.getTime());
    });
  });

  describe('agent socket liveness', () => {
    it('does not mark an agent offline while it has a tracked socket', async () => {
      const rawToken = 'liveness-socket-token';
      const connected = await seedAgent({ status: 'offline', token: hashToken(rawToken) });
      const unsocketed = await seedAgent({
        status: 'online',
        lastSeen: new Date(Date.now() - TIMEOUT - 60_000),
      });
      const sweepNow = Date.now() + TIMEOUT + 10_000;

      const wss = initAgentWebSocketServer();
      try {
        const socket = new FakeAgentSocket();
        wss.emit('connection', socket, { headers: { authorization: `Bearer ${rawToken}` } });
        await flushDb();
        // handleConnection ran: the agent was greeted and marked online.
        expect(socket.sent[0]).toEqual({ type: 'agent:hello', payload: { agentId: connected.id } });
        expect((await mustGetAgent(connected.id)).status).toBe('online');

        await sweepTimedOutAgents(sweepNow);
        await flushDb();

        // The connected agent is skipped even though the sweep horizon is past
        // its last contact; the unsocketed stale agent is swept.
        expect((await mustGetAgent(connected.id)).status).toBe('online');
        expect((await mustGetAgent(unsocketed.id)).status).toBe('offline');

        // The last socket closing clears the agent's liveness state and marks
        // it offline.
        socket.close();
        await flushDb();
        expect((await mustGetAgent(connected.id)).status).toBe('offline');
      } finally {
        wss.close();
      }
    });

    it('closeAgentSockets closes tracked sockets and clears liveness state', async () => {
      const rawToken = 'liveness-close-token';
      const agent = await seedAgent({ status: 'offline', token: hashToken(rawToken) });

      const wss = initAgentWebSocketServer();
      try {
        const socket = new FakeAgentSocket();
        wss.emit('connection', socket, { headers: { authorization: `Bearer ${rawToken}` } });
        await flushDb();
        expect(socket.sent[0]).toEqual({ type: 'agent:hello', payload: { agentId: agent.id } });

        closeAgentSockets(agent.id);
        await flushDb();

        expect(socket.readyState).toBe(WebSocket.CLOSED);
        expect(socket.closedWith?.code).toBe(1000);
        expect((await mustGetAgent(agent.id)).status).toBe('offline');
      } finally {
        wss.close();
      }
    });
  });
}
