import { eq } from 'drizzle-orm';
import { WebSocketServer, WebSocket } from 'ws';
import { env } from '../config';
import { db } from '../db/client';
import { agents, type Agent } from '../db/schema';
import { isUniqueConstraintError } from '../db/errors';
import { hashToken } from '../auth/crypto';
import { ROLES } from '../shared/permissions';
import { extractAgentToken } from '../middleware/agent-auth';
import { AgentResource, AgentLogResource } from '../modules/agents/agents.resource';
import { broadcast } from './index';
import type { SerializedAgent, SerializedAgentLog } from './events';
import { registerCommandSocket, unregisterCommandSocket, setCommandCapabilities, handleCommandAck, handleJoinLinkResult } from './agent-commands';
import { persistAgentLog, pruneAgentLogs, AGENT_LOG_MESSAGE_MAX, AGENT_LOG_CLEANUP_INTERVAL_MS } from '@/modules/agents/log-retention';

/** Extended agent socket with its authenticated agent and heartbeat flag. */
interface AgentSocket extends WebSocket {
  agent?: Agent;
  isAlive: boolean;
}

/** Open sockets per agent id, so the last disconnect marks the agent offline. */
const socketsByAgent = new Map<number, Set<AgentSocket>>();

/** Rolling log timestamps per agent id, used for the 100-per-10s rate limit. */
const logTimestamps = new Map<number, number[]>();

/** Last contact (connect, pong, or any message) per agent id, ms epoch. */
const lastContactByAgent = new Map<number, number>();

/** Last time lastSeen was persisted per agent id (throttle for DB writes). */
const lastSeenPersistedAt = new Map<number, number>();

/** Persist lastSeen at most this often per agent, no matter how chatty it is. */
const LAST_SEEN_PERSIST_INTERVAL_MS = 30_000;

const LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error']);
const LOG_RATE_LIMIT = 100;
const LOG_RATE_WINDOW_MS = 10_000;
// Bounded process-lifetime deduplication, including in-flight writes. Reconnects
// are safe; process restarts or eviction can create duplicate rows on retry.
const logDeliveries = new Map<string, Promise<void>>();
const LOG_DEDUP_MAX = 50_000;

const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_REGEX = /^[0-9a-fA-F:]+$/;

function isValidIp(value: string): boolean {
  if (IPV4_REGEX.test(value)) {
    return value.split('.').every((part) => {
      const n = Number(part);
      return Number.isInteger(n) && n >= 0 && n <= 255;
    });
  }
  // IPv6 literals contain colons and only hex digits/colons.
  return value.includes(':') && IPV6_REGEX.test(value);
}

function send(socket: AgentSocket, message: unknown): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify(message));
}

function markAgentOnline(agent: { id: number }): void {
  db.update(agents)
    .set({ status: 'online', lastSeen: new Date() })
    .where(eq(agents.id, agent.id))
    .then(() => broadcast({ type: 'agent:online', payload: { id: agent.id } }, { roles: [ROLES.ADMIN] }))
    .catch(() => { /* best effort */ });
}

function markAgentOffline(agent: { id: number }): void {
  db.select({ status: agents.status })
    .from(agents)
    .where(eq(agents.id, agent.id))
    .limit(1)
    .then(([current]) => {
      // Already offline (or deleted): nothing to do, no duplicate broadcast.
      if (!current || current.status === 'offline') return;
      return db
        .update(agents)
        .set({ status: 'offline' })
        .where(eq(agents.id, agent.id))
        .then(() => broadcast({ type: 'agent:offline', payload: { id: agent.id } }, { roles: [ROLES.ADMIN] }));
    })
    .catch(() => { /* best effort */ });
}

/**
 * Record contact from an agent. Anything the agent does counts: connecting,
 * answering a protocol ping (pong), sending a message, or calling an
 * agent-authenticated HTTP route (via servers.lifecycle.ts). Persists
 * lastSeen — and revives an agent currently marked offline — at most once
 * per LAST_SEEN_PERSIST_INTERVAL_MS per agent.
 */
export function noteAgentContact(agentId: number, now = Date.now()): void {
  lastContactByAgent.set(agentId, now);
  const persistedAt = lastSeenPersistedAt.get(agentId) ?? 0;
  if (now - persistedAt < LAST_SEEN_PERSIST_INTERVAL_MS) return;
  lastSeenPersistedAt.set(agentId, now);
  db.select({ status: agents.status })
    .from(agents)
    .where(eq(agents.id, agentId))
    .limit(1)
    .then(([current]) => {
      if (!current) return; // Agent deleted.
      if (current.status === 'online') {
        return db.update(agents).set({ lastSeen: new Date(now) }).where(eq(agents.id, agentId));
      }
      return db
        .update(agents)
        .set({ status: 'online', lastSeen: new Date(now) })
        .where(eq(agents.id, agentId))
        .then(() => broadcast({ type: 'agent:online', payload: { id: agentId } }, { roles: [ROLES.ADMIN] }));
    })
    .catch(() => { /* best effort */ });
}

/**
 * Ids of agents whose most recent known contact — the in-memory map, falling
 * back to the persisted lastSeen — is older than the timeout. Pure; exported
 * for tests.
 */
export function findTimedOutAgents(
  rows: Pick<Agent, 'id' | 'lastSeen'>[],
  lastContact: Map<number, number>,
  now: number,
  timeoutMs: number,
): number[] {
  const timedOut: number[] = [];
  for (const row of rows) {
    const last = Math.max(lastContact.get(row.id) ?? 0, row.lastSeen?.getTime() ?? 0);
    if (now - last > timeoutMs) timedOut.push(row.id);
  }
  return timedOut;
}

/**
 * Mark agents with no contact within AGENT_HEARTBEAT_TIMEOUT_MS offline.
 * Agents with a tracked socket are skipped: the ping/pong sweep owns
 * dead-transport detection for them (it fires well before the timeout), and
 * skipping avoids racing a reconnecting agent's markAgentOnline. This sweep
 * is the backstop for agents ping/pong cannot see — online in the DB with no
 * connected socket, e.g. after a server restart. Exported for tests.
 */
export async function sweepTimedOutAgents(now = Date.now()): Promise<void> {
  const rows = await db
    .select({ id: agents.id, lastSeen: agents.lastSeen })
    .from(agents)
    .where(eq(agents.status, 'online'));

  for (const id of findTimedOutAgents(rows, lastContactByAgent, now, env.AGENT_HEARTBEAT_TIMEOUT_MS)) {
    const sockets = socketsByAgent.get(id);
    if (sockets !== undefined && sockets.size > 0) continue;
    lastContactByAgent.delete(id);
    lastSeenPersistedAt.delete(id);
    markAgentOffline({ id });
  }
}

async function handleInfoMessage(socket: AgentSocket, payload: unknown): Promise<void> {
  const agent = socket.agent;
  if (!agent) return;
  if (typeof payload !== 'object' || payload === null) return;

  const body = payload as Record<string, unknown>;
  const updates: Partial<typeof agents.$inferInsert> = {};

  if (typeof body.name === 'string' && body.name.length > 0 && body.name.length <= 255) {
    updates.name = body.name;
  }
  if (typeof body.os === 'string' && body.os.length > 0 && body.os.length <= 100) {
    updates.os = body.os;
  }
  if (typeof body.hostname === 'string' && body.hostname.length > 0 && body.hostname.length <= 255) {
    updates.hostname = body.hostname;
  } else if (body.hostname === null) {
    updates.hostname = null;
  }
  if (typeof body.version === 'string' && body.version.length > 0 && body.version.length <= 50) {
    updates.version = body.version;
  } else if (body.version === null) {
    updates.version = null;
  }
  if (typeof body.ip === 'string' && isValidIp(body.ip)) updates.ip = body.ip;
  if (
    typeof body.apiPort === 'number' &&
    Number.isInteger(body.apiPort) &&
    body.apiPort >= 1 &&
    body.apiPort <= 65535
  ) {
    updates.apiPort = body.apiPort;
  } else if (body.apiPort === null) {
    updates.apiPort = null;
  }

  if (Object.keys(updates).length === 0) return;

  try {
    await db.update(agents).set(updates).where(eq(agents.id, agent.id));
  } catch (err) {
    // A duplicate name is the only expected failure; keep the connection alive.
    if (isUniqueConstraintError(err)) return;
    throw err;
  }

  const [row] = await db.select().from(agents).where(eq(agents.id, agent.id)).limit(1);
  if (!row) return;
  socket.agent = row;
  broadcast(
    { type: 'agent:updated', payload: AgentResource.make(row) as unknown as SerializedAgent },
    { roles: [ROLES.ADMIN] },
  );
}

async function handleLogMessage(socket: AgentSocket, agent: Agent, payload: unknown): Promise<void> {
  if (typeof payload !== 'object' || payload === null) return;
  const body = payload as Record<string, unknown>;

  const level = typeof body.level === 'string' && LOG_LEVELS.has(body.level) ? body.level : 'info';
  if (typeof body.message !== 'string' || body.message.length === 0) return;
  const message = body.message.slice(0, AGENT_LOG_MESSAGE_MAX);
  const eventId = typeof body.eventId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.eventId)
    ? body.eventId : null;
  const key = eventId === null ? null : `${agent.id}:${eventId}`;
  const ack = (): void => {
    if (eventId !== null) send(socket, { type: 'agent:log:ack', payload: { eventId } });
  };
  if (key !== null) {
    const existing = logDeliveries.get(key);
    if (existing) { await existing; ack(); return; }
  }

  const now = Date.now();
  const recent = (logTimestamps.get(agent.id) ?? []).filter((t) => now - t < LOG_RATE_WINDOW_MS);
  if (recent.length >= LOG_RATE_LIMIT) {
    logTimestamps.set(agent.id, recent);
    return;
  }
  recent.push(now);
  logTimestamps.set(agent.id, recent);

  // Client event time is informational; createdAt remains server receipt time.
  const clientTime = typeof body.timestamp === 'string' ? new Date(body.timestamp) : null;
  const timestamp = clientTime !== null && Number.isFinite(clientTime.getTime()) &&
    clientTime.getTime() >= 0 && clientTime.getTime() <= now + 300_000 ? clientTime : new Date(now);
  const persistence = (async () => {
    const row = persistAgentLog(db, { agentId: agent.id, level, message, timestamp });
    // A UI broadcast failure must not turn a persisted event into an unacked one.
    try {
      broadcast(
        { type: 'agent:log', payload: AgentLogResource.make(row) as unknown as SerializedAgentLog },
        { roles: [ROLES.ADMIN] },
      );
    } catch { /* Persistence is the acknowledgment boundary. */ }
  })();
  if (key !== null) {
    logDeliveries.set(key, persistence);
    if (logDeliveries.size > LOG_DEDUP_MAX) logDeliveries.delete(logDeliveries.keys().next().value!);
  }
  try {
    await persistence;
  } catch (error) {
    if (key !== null) logDeliveries.delete(key);
    throw error; // No acknowledgment: the agent retries later.
  }
  ack(); // Keep dedup state even if the socket fails while sending the ack.
}

async function handleMessage(socket: AgentSocket, data: WebSocket.RawData): Promise<void> {
  const agent = socket.agent;
  if (!agent) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString());
  } catch {
    return;
  }
  if (typeof parsed !== 'object' || parsed === null) return;

  const { type, payload } = parsed as { type?: unknown; payload?: unknown };
  if (typeof type !== 'string') return;

  noteAgentContact(agent.id);

  switch (type) {
    case 'agent:hello':
    case 'agent:info':
      setCommandCapabilities(socket, payload);
      await handleInfoMessage(socket, payload);
      return;
    case 'agent:command:ack':
      handleCommandAck(socket, payload);
      return;
    case 'agent:join-link:result':
      handleJoinLinkResult(socket, payload);
      return;
    case 'agent:log':
      await handleLogMessage(socket, agent, payload);
      return;
    case 'agent:heartbeat': {
      // lastSeen persistence is handled (throttled) by noteAgentContact.
      // Sweep the rate-limit bucket once it is older than the window.
      const timestamps = logTimestamps.get(agent.id);
      if (timestamps !== undefined && timestamps.length > 0) {
        const newest = timestamps[timestamps.length - 1] ?? 0;
        if (Date.now() - newest >= LOG_RATE_WINDOW_MS) logTimestamps.delete(agent.id);
      }
      return;
    }
    default:
      return;
  }
}

export function hasAgentConnection(agentId: number): boolean {
  return (socketsByAgent.get(agentId)?.size ?? 0) > 0;
}

/** Close every open socket for an agent (used when its row is deleted). */
export function closeAgentSockets(agentId: number): void {
  // Liveness entries exist even without a socket (HTTP reports stamp them),
  // and the sweep never fires for a deleted row, so clean them up first.
  lastContactByAgent.delete(agentId);
  lastSeenPersistedAt.delete(agentId);
  const sockets = socketsByAgent.get(agentId);
  if (!sockets) return;
  for (const socket of sockets) {
    try {
      socket.close(1000, 'Agent deleted');
    } catch { /* best effort */ }
  }
  socketsByAgent.delete(agentId);
}

function handleConnection(socket: AgentSocket, agent: Agent): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  socket.agent = agent;
  socket.isAlive = true;
  if (agent.token) registerCommandSocket(socket, agent.id, agent.token);

  let sockets = socketsByAgent.get(agent.id);
  if (!sockets) {
    sockets = new Set();
    socketsByAgent.set(agent.id, sockets);
  }
  sockets.add(socket);

  // Connecting counts as contact. markAgentOnline persists lastSeen, so
  // stamp the throttle to avoid an immediate rewrite.
  const now = Date.now();
  lastContactByAgent.set(agent.id, now);
  lastSeenPersistedAt.set(agent.id, now);

  markAgentOnline({ id: agent.id });
  send(socket, { type: 'agent:hello', payload: { agentId: agent.id } });

  socket.on('pong', () => {
    socket.isAlive = true;
    // A pong proves the agent is still there; keep its contact fresh.
    noteAgentContact(agent.id);
  });

  socket.on('message', (data) => {
    void handleMessage(socket, data).catch(() => { /* keep the socket alive */ });
  });

  socket.on('close', () => {
    unregisterCommandSocket(socket);
    const tracked = socketsByAgent.get(agent.id);
    if (!tracked) return;
    tracked.delete(socket);
    if (tracked.size === 0) {
      socketsByAgent.delete(agent.id);
      lastContactByAgent.delete(agent.id);
      lastSeenPersistedAt.delete(agent.id);
      markAgentOffline({ id: agent.id });
    }
  });

  socket.on('error', () => { /* connection will close */ });
}

/**
 * Initialize the agent WebSocket server. Agents connect at /ws/agent and
 * authenticate with their bearer token. This is separate from the user-facing
 * /ws server, which uses session cookies. The server is created with
 * `noServer` and routed by `installWebSocketUpgradeDispatcher`.
 */
export function initAgentWebSocketServer(): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  // Also trim historical/inactive agents, including installations predating budgets.
  const cleanupLogs = (): void => {
    try { pruneAgentLogs(db); }
    catch { console.error('Agent log retention cleanup failed; retrying on next interval'); }
  };
  cleanupLogs();
  const logCleanupInterval = setInterval(cleanupLogs, AGENT_LOG_CLEANUP_INTERVAL_MS);
  logCleanupInterval.unref();

  wss.on('connection', (ws: WebSocket, req) => {
    const token = extractAgentToken(req);
    if (!token) {
      ws.close(4001, 'Invalid agent token');
      return;
    }

    db.select()
      .from(agents)
      .where(eq(agents.token, hashToken(token)))
      .limit(1)
      .then(([agent]) => {
        if (!agent) {
          ws.close(4001, 'Invalid agent token');
          return;
        }
        handleConnection(ws as AgentSocket, agent);
      })
      .catch(() => {
        ws.close(4001, 'Invalid agent token');
      });
  });

  // Heartbeat: terminate sockets that never answered the previous ping.
  const interval = setInterval(() => {
    wss.clients.forEach((ws) => {
      const socket = ws as AgentSocket;
      if (socket.isAlive === false) {
        socket.terminate();
        return;
      }
      socket.isAlive = false;
      socket.ping();
    });
  }, 30_000);

  // Liveness: mark agents with no contact (message, pong, or
  // agent-authenticated HTTP) within AGENT_HEARTBEAT_TIMEOUT_MS offline.
  // The cadence derives from the timeout: often enough to catch a silent
  // agent promptly, capped so tests can use a small timeout without making
  // the sweep hot in production.
  const livenessIntervalMs = Math.min(
    15_000,
    Math.max(250, Math.floor(env.AGENT_HEARTBEAT_TIMEOUT_MS / 4)),
  );
  const livenessInterval = setInterval(() => {
    sweepTimedOutAgents().catch(() => { /* best effort */ });
  }, livenessIntervalMs);
  livenessInterval.unref();

  wss.on('close', () => {
    clearInterval(interval);
    clearInterval(livenessInterval);
    clearInterval(logCleanupInterval);
  });

  return wss;
}
