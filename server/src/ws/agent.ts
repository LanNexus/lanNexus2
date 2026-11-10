import { eq } from 'drizzle-orm';
import { WebSocketServer, WebSocket } from 'ws';
import { db } from '../db/client';
import { agents, agentLogs, type Agent } from '../db/schema';
import { isUniqueConstraintError } from '../db/errors';
import { hashToken } from '../auth/crypto';
import { ROLES } from '../shared/permissions';
import { extractAgentToken } from '../middleware/agent-auth';
import { AgentResource, AgentLogResource } from '../modules/agents/agents.resource';
import { broadcast } from './index';
import type { SerializedAgent, SerializedAgentLog } from './events';

/** Extended agent socket with its authenticated agent and heartbeat flag. */
interface AgentSocket extends WebSocket {
  agent?: Agent;
  isAlive: boolean;
}

/** Open sockets per agent id, so the last disconnect marks the agent offline. */
const socketsByAgent = new Map<number, Set<AgentSocket>>();

/** Rolling log timestamps per agent id, used for the 100-per-10s rate limit. */
const logTimestamps = new Map<number, number[]>();

const LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error']);
const LOG_RATE_LIMIT = 100;
const LOG_RATE_WINDOW_MS = 10_000;
const LOG_MESSAGE_MAX = 10_000;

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

function markAgentOnline(agent: Agent): void {
  db.update(agents)
    .set({ status: 'online', lastSeen: new Date() })
    .where(eq(agents.id, agent.id))
    .then(() => broadcast({ type: 'agent:online', payload: { id: agent.id } }, { roles: [ROLES.ADMIN] }))
    .catch(() => { /* best effort */ });
}

function markAgentOffline(agent: Agent): void {
  db.update(agents)
    .set({ status: 'offline' })
    .where(eq(agents.id, agent.id))
    .then(() => broadcast({ type: 'agent:offline', payload: { id: agent.id } }, { roles: [ROLES.ADMIN] }))
    .catch(() => { /* best effort */ });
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

async function handleLogMessage(agent: Agent, payload: unknown): Promise<void> {
  if (typeof payload !== 'object' || payload === null) return;
  const body = payload as Record<string, unknown>;

  const level = typeof body.level === 'string' && LOG_LEVELS.has(body.level) ? body.level : 'info';
  if (typeof body.message !== 'string' || body.message.length === 0) return;
  const message = body.message.slice(0, LOG_MESSAGE_MAX);

  const now = Date.now();
  const recent = (logTimestamps.get(agent.id) ?? []).filter((t) => now - t < LOG_RATE_WINDOW_MS);
  if (recent.length >= LOG_RATE_LIMIT) {
    logTimestamps.set(agent.id, recent);
    return;
  }
  recent.push(now);
  logTimestamps.set(agent.id, recent);

  // The timestamp is always server time; client timestamps are not trusted.
  const [row] = await db.insert(agentLogs).values({
    agentId: agent.id,
    level,
    message,
  }).returning();

  broadcast(
    { type: 'agent:log', payload: AgentLogResource.make(row!) as unknown as SerializedAgentLog },
    { roles: [ROLES.ADMIN] },
  );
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

  switch (type) {
    case 'agent:hello':
    case 'agent:info':
      await handleInfoMessage(socket, payload);
      return;
    case 'agent:log':
      await handleLogMessage(agent, payload);
      return;
    case 'agent:heartbeat': {
      await db.update(agents).set({ lastSeen: new Date() }).where(eq(agents.id, agent.id));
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

/** Close every open socket for an agent (used when its row is deleted). */
export function closeAgentSockets(agentId: number): void {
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
  socket.agent = agent;
  socket.isAlive = true;

  let sockets = socketsByAgent.get(agent.id);
  if (!sockets) {
    sockets = new Set();
    socketsByAgent.set(agent.id, sockets);
  }
  sockets.add(socket);

  markAgentOnline(agent);
  send(socket, { type: 'agent:hello', payload: { agentId: agent.id } });

  socket.on('pong', () => {
    socket.isAlive = true;
  });

  socket.on('message', (data) => {
    void handleMessage(socket, data).catch(() => { /* keep the socket alive */ });
  });

  socket.on('close', () => {
    const tracked = socketsByAgent.get(agent.id);
    if (!tracked) return;
    tracked.delete(socket);
    if (tracked.size === 0) {
      socketsByAgent.delete(agent.id);
      markAgentOffline(agent);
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

  wss.on('close', () => {
    clearInterval(interval);
  });

  return wss;
}
