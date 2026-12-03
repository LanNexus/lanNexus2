import { hostname } from 'node:os';
import WebSocket from 'ws';
import { z } from 'zod';
import {
  VERSION,
  clearState,
  platformLabel,
  saveState,
  wsUrlFromBase,
  type AgentConfig,
  type AgentState,
  type LogLevel,
} from '../config';
import type { AgentLogger, LogEntry } from '../logger';
import { LogOutbox } from '../core/log-outbox';
import { resolveJoinLink } from '../core/resolve-join-link';
import { LIFECYCLE_CAPABILITY, LIFECYCLE_COMPLETION_CAPABILITY, MAX_COMMAND_BYTES, lifecycleCommandSchema, type LifecycleCommandHandler, type LifecycleAckResult } from './lifecycle-protocol';

const MAX_OUTBOUND_QUEUE = 500;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const TOKEN_INVALID_CLOSE_CODE = 4001;
const REQUEST_TIMEOUT_MS = 15_000;

const registerResponseSchema = z.object({
  agent: z.object({
    id: z.number().int(),
    name: z.string(),
    os: z.string(),
    ip: z.string(),
    apiPort: z.number().int().nullable().optional(),
    status: z.string().optional(),
    version: z.string().nullable().optional(),
    lastSeen: z.string().nullable().optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  }),
  token: z.string().min(1),
});

const serverMessageSchema = z.object({
  type: z.string(),
  payload: z.unknown().optional(),
});

const agentHelloPayloadSchema = z.object({
  agentId: z.number().int(),
});
const joinLinkRequestSchema = z.object({
  requestId: z.string().uuid(), serverId: z.number().int().positive().safe(),
  script: z.string().min(1).max(128 * 1024),
});

export interface RegisteredAgent {
  id: number;
  name: string;
  os: string;
  ip: string;
  apiPort: number | null;
  status: string;
  version: string | null;
  lastSeen: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentInfo {
  name: string;
  os: string;
  hostname: string;
  version: string;
  ip: string;
  apiPort: number;
  capabilities: string[];
}

export interface RegistrationResult {
  agent: RegisteredAgent;
  token: string;
}

/**
 * Client for the central lanNexus2 server: registration, the agent WebSocket,
 * and the reporting endpoints used by later lifecycle phases.
 */
export class ServerClient {
  private readonly config: AgentConfig;
  private readonly logger: AgentLogger;
  private readonly wsUrl: string;
  private state: AgentState;

  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private closedByUser = false;
  private readonly outboundQueue: string[] = [];
  private readonly logOutbox: LogOutbox;
  private logTimer: ReturnType<typeof setInterval> | null = null;
  private readonly logSentAt = new Map<string, number>();
  private lifecycleHandler: LifecycleCommandHandler | null = null;
  private helloSocket: WebSocket | null = null;
  private activeCommands = 0;
  private readonly activeJoinLookups = new Set<number>();

  constructor(config: AgentConfig, logger: AgentLogger, state: AgentState) {
    this.config = config;
    this.logger = logger;
    this.state = state;
    this.wsUrl = wsUrlFromBase(config.server);
    this.logOutbox = new LogOutbox(config.dataDir, config.server);
    this.logTimer = setInterval(() => this.pumpLogs(), 250);
    this.logTimer.unref();
  }

  get agentId(): number | null {
    return this.state.agentId;
  }

  /** Handler must durably persist and enqueue before acknowledging acceptance. */
  setLifecycleCommandHandler(handler: LifecycleCommandHandler | null): void {
    this.lifecycleHandler = handler;
    if (handler !== null && !this.allowsLifecycleTransport()) {
      this.logger.warn(
        'Lifecycle commands are disabled over HTTP. Use an HTTPS controller URL or, on a trusted LAN, ' +
        'use the agent-lan build or set AGENT_ALLOW_INSECURE_EXECUTION=true.',
      );
    }
    if (this.socket?.readyState === WebSocket.OPEN) this.sendInfo();
  }

  private allowsLifecycleTransport(): boolean {
    return new URL(this.config.server).protocol === 'https:' || this.config.allowInsecureExecution === true;
  }

  private lifecycleEnabled(): boolean {
    return backendReady() && this.lifecycleHandler !== null && this.allowsLifecycleTransport();
  }

  get token(): string | null {
    return this.state.token;
  }

  /** Register with the central server and persist the issued token. */
  async register(): Promise<RegistrationResult> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.state.token !== null) {
      headers.authorization = `Bearer ${this.state.token}`;
    }

    const response = await fetch(`${this.config.server}/api/v1/agents/register`, {
      method: 'POST',
      headers,
      body: JSON.stringify(this.collectInfo()),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status === 409) {
      await discardBody(response);
      throw new Error(
        `Registration rejected by ${this.config.server}: an agent named "${this.config.name}" already exists`,
      );
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Registration failed (HTTP ${response.status})${text === '' ? '' : `: ${text}`}`);
    }

    const body: unknown = await response.json().catch(() => null);
    const parsed = registerResponseSchema.safeParse(body);
    if (!parsed.success) {
      throw new Error(`Registration returned an unexpected response: ${parsed.error.message}`);
    }

    const { agent, token } = parsed.data;
    const registered: RegisteredAgent = {
      id: agent.id,
      name: agent.name,
      os: agent.os,
      ip: agent.ip,
      apiPort: agent.apiPort ?? null,
      status: agent.status ?? 'offline',
      version: agent.version ?? null,
      lastSeen: agent.lastSeen ?? null,
      createdAt: agent.createdAt ?? '',
      updatedAt: agent.updatedAt ?? '',
    };

    this.state = {
      serverUrl: this.config.server,
      token,
      agentId: agent.id,
      name: this.config.name,
    };
    saveState(this.config.dataDir, this.state);

    this.logger.info(`Registered as agent ${agent.id}`);
    return { agent: registered, token };
  }

  /** Open the agent WebSocket and send the initial hello on open. */
  connect(): void {
    if (this.closedByUser) return;

    const existing = this.socket;
    if (
      existing !== null &&
      (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    if (this.state.token === null) {
      this.logger.warn('Cannot open the agent WebSocket without a token');
      return;
    }

    const socket = new WebSocket(this.wsUrl, {
      headers: { authorization: `Bearer ${this.state.token}` },
      maxPayload: MAX_COMMAND_BYTES,
    });
    this.socket = socket;
    this.helloSocket = null;

    socket.on('open', () => {
      if (this.socket !== socket) return;
      this.reconnectAttempts = 0;
      this.logger.info(`Connected to ${this.wsUrl}`);
      this.sendHello();
      this.flushOutboundQueue();
    });

    socket.on('message', (data) => {
      if (this.socket === socket && !this.closedByUser) this.handleMessage(data, socket);
    });

    socket.on('close', (code) => {
      if (this.socket === socket) this.socket = null;
      this.logger.warn(`WebSocket closed (code ${code})`);

      if (code === TOKEN_INVALID_CLOSE_CODE) {
        void this.handleInvalidToken();
        return;
      }
      this.scheduleReconnect();
    });

    socket.on('error', (error) => {
      this.logger.warn(`WebSocket error: ${error.message}`);
    });
  }

  /** Send a message when connected, otherwise queue it (oldest dropped past 500). */
  send(type: string, payload: unknown): void {
    const message = JSON.stringify({ type, payload });
    const socket = this.socket;
    if (socket !== null && socket.readyState === WebSocket.OPEN) {
      socket.send(message);
      return;
    }
    this.enqueue(message);
  }

  heartbeat(): void {
    this.send('agent:heartbeat', {});
  }

  sendInfo(): void {
    this.send('agent:info', this.collectInfo());
  }

  sendHello(): void {
    this.send('agent:hello', this.collectInfo());
  }

  log(level: LogLevel, message: string, timestamp = new Date().toISOString()): void {
    if (this.closedByUser) return;
    this.logOutbox.append(level, message, timestamp);
  }

  /** Forward the rendered context (including Error stacks) and original time. */
  logEntry(entry: LogEntry): void {
    const prefix = `${entry.timestamp} [${entry.level.toUpperCase()}] `;
    this.log(entry.level, entry.line.startsWith(prefix) ? entry.line.slice(prefix.length) : entry.line, entry.timestamp);
  }

  /** Best effort delivery before close(); timeout leaves unacked events on disk. */
  async drainLogs(timeoutMs = 5_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closedByUser && this.logOutbox.count > 0 && Date.now() < deadline) {
      await Bun.sleep(50);
    }
    return !this.closedByUser && this.logOutbox.count === 0;
  }

  private pumpLogs(): void {
    const socket = this.socket;
    if (this.closedByUser || socket?.readyState !== WebSocket.OPEN || socket.bufferedAmount > 64 * 1024) return;
    try {
      const pending = this.logOutbox.peek(100);
      const retained = new Set(pending.map(event => event.eventId));
      for (const id of this.logSentAt.keys()) if (!retained.has(id)) this.logSentAt.delete(id);
      const event = pending.find(item => Date.now() - (this.logSentAt.get(item.eventId) ?? 0) >= 15_000);
      if (!event) return;
      // Four events/second including retries stays below the server's 100/10s.
      socket.send(JSON.stringify({ type: 'agent:log', payload: event }));
      this.logSentAt.set(event.eventId, Date.now());
    } catch { /* Keep unacknowledged events for a later tick/restart. */ }
  }

  async reportInstallStatus(serverId: number, payload: Record<string, unknown>): Promise<void> {
    await this.postReport('PATCH', `/api/v1/servers/${serverId}/install-status`, payload);
  }

  async reportRunStatus(serverId: number, payload: Record<string, unknown>): Promise<void> {
    await this.postReport('PATCH', `/api/v1/servers/${serverId}/run-status`, payload);
  }

  async reportHeartbeat(serverId: number, payload: Record<string, unknown>): Promise<void> {
    await this.postReport('POST', `/api/v1/servers/${serverId}/heartbeat`, payload);
  }

  /** Clear timers and close the socket. Safe to call more than once. */
  close(): void {
    if (this.closedByUser) return;
    this.closedByUser = true;
    if (this.logTimer !== null) clearInterval(this.logTimer);
    this.logTimer = null;
    this.logOutbox.close();

    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const socket = this.socket;
    this.socket = null;
    if (socket !== null) {
      try {
        socket.close(1000, 'Agent shutting down');
      } catch {
        // Best effort.
      }
    }

    this.outboundQueue.length = 0;
  }

  private collectInfo(): AgentInfo {
    return {
      name: this.config.name,
      os: platformLabel(),
      hostname: hostname(),
      version: VERSION,
      ip: this.config.ip,
      apiPort: this.config.port,
      capabilities: this.lifecycleEnabled() ? [LIFECYCLE_CAPABILITY, LIFECYCLE_COMPLETION_CAPABILITY, 'join-link:v1'] : [],
    };
  }

  private handleMessage(data: unknown, socket: WebSocket): void {
    const text = rawDataToString(data);
    if (text === null || Buffer.byteLength(text) > MAX_COMMAND_BYTES) {
      this.logger.warn('Received an unsupported WebSocket message');
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.logger.warn('Received an invalid JSON WebSocket message');
      return;
    }

    const message = serverMessageSchema.safeParse(parsed);
    if (!message.success) {
      this.logger.warn('Received an unrecognized WebSocket message');
      return;
    }

    const { type, payload } = message.data;
    if (type === 'agent:command') {
      if (this.helloSocket === socket) void this.handleLifecycleCommand(socket, payload);
      return;
    }
    if (type === 'agent:join-link:request') {
      if (this.helloSocket === socket) void this.handleJoinLinkRequest(socket, payload);
      return;
    }
    if (type === 'agent:log:ack') {
      const ack = z.object({ eventId: z.string().uuid() }).safeParse(payload);
      if (ack.success && !this.closedByUser) {
        try {
          this.logOutbox.acknowledge(ack.data.eventId);
          this.logSentAt.delete(ack.data.eventId);
        } catch { /* Retry if local acknowledgment could not be persisted. */ }
      }
      return;
    }
    if (type === 'agent:hello') {
      const hello = agentHelloPayloadSchema.safeParse(payload);
      if (!hello.success || hello.data.agentId <= 0 || hello.data.agentId !== this.state.agentId) {
        this.logger.warn('Received an invalid agent:hello message');
        return;
      }
      this.state.agentId = hello.data.agentId;
      this.helloSocket = socket;
      saveState(this.config.dataDir, this.state);
      this.logger.info(`Server acknowledged agent ${hello.data.agentId}`);
      return;
    }

    this.logger.debug(`Received WebSocket message: ${type}`);
  }

  private async handleJoinLinkRequest(socket: WebSocket, payload: unknown): Promise<void> {
    const parsed = joinLinkRequestSchema.safeParse(payload);
    const agentId = this.state.agentId;
    if (!parsed.success || agentId === null || !this.lifecycleEnabled() || this.socket !== socket || this.closedByUser) return;
    const { requestId, serverId, script } = parsed.data;
    let link: string | null = null;
    if (this.activeJoinLookups.size < 4 && !this.activeJoinLookups.has(serverId)) {
      this.activeJoinLookups.add(serverId);
      try { link = await resolveJoinLink(this.config, agentId, serverId, script); }
      catch { /* Do not forward local credentials, response bodies or errors. */ }
      finally { this.activeJoinLookups.delete(serverId); }
    }
    if (this.socket !== socket || socket.readyState !== WebSocket.OPEN || this.closedByUser) return;
    try { socket.send(JSON.stringify({ type: 'agent:join-link:result', payload: { requestId, link } })); }
    catch { /* The controller expires disconnected requests. */ }
  }

  private async handleLifecycleCommand(socket: WebSocket, payload: unknown): Promise<void> {
    const parsed = lifecycleCommandSchema.safeParse(payload);
    if (!parsed.success) return;
    const command = parsed.data;
    if (command.agentId !== this.state.agentId || this.socket !== socket || this.helloSocket !== socket) return;
    let result: LifecycleAckResult;
    if (!this.lifecycleEnabled() || !this.lifecycleHandler) {
      result = { accepted: false, code: 'EXECUTION_DISABLED' };
    } else if (command.expiresAt <= Date.now() || command.issuedAt > Date.now() + 5000) {
      result = { accepted: false, code: 'COMMAND_EXPIRED' };
    } else if (this.activeCommands >= 32) {
      result = { accepted: false, code: 'BUSY' };
    } else {
      this.activeCommands++;
      try {
        result = await this.lifecycleHandler(command);
      } catch {
        // Persistence may have succeeded before a handler failure: no false rejection.
        return;
      } finally { this.activeCommands--; }
    }
    if (this.socket !== socket || socket.readyState !== WebSocket.OPEN || this.closedByUser) return;
    // Never enqueue an acknowledgment onto a replacement connection or log outbox.
    try {
      socket.send(JSON.stringify({ type: 'agent:command:ack', payload: {
        version: 1, commandId: command.commandId, agentId: command.agentId,
        accepted: result.accepted === true,
        ...(result.code === undefined ? {} : { code: result.code.slice(0, 100) }),
        ...(result.message === undefined ? {} : { message: result.message.slice(0, 1000) }),
      } }));
    } catch { /* A lost acknowledgment is deliberately ambiguous. */ }
  }

  private enqueue(message: string): void {
    this.outboundQueue.push(message);
    if (this.outboundQueue.length > MAX_OUTBOUND_QUEUE) {
      this.outboundQueue.splice(0, this.outboundQueue.length - MAX_OUTBOUND_QUEUE);
    }
  }

  private flushOutboundQueue(): void {
    const socket = this.socket;
    if (socket === null || socket.readyState !== WebSocket.OPEN) return;
    const pending = this.outboundQueue.splice(0);
    for (const message of pending) {
      socket.send(message);
    }
  }

  private scheduleReconnect(): void {
    if (this.closedByUser) return;
    if (this.reconnectTimer !== null) return;

    const delay = Math.min(RECONNECT_BASE_MS * 2 ** this.reconnectAttempts, RECONNECT_MAX_MS);
    this.reconnectAttempts += 1;
    this.logger.info(`Reconnecting to the server in ${delay} ms`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.ensureConnected();
    }, delay);
  }

  /** Register (if needed) and connect, retrying registration with backoff. */
  async ensureConnected(): Promise<void> {
    if (this.closedByUser) return;

    if (this.state.token === null) {
      try {
        await this.register();
      } catch (error) {
        this.logger.error('Agent registration failed', error);
        this.scheduleReconnect();
        return;
      }
    }

    this.connect();
  }

  private async handleInvalidToken(): Promise<void> {
    this.logger.warn('The server rejected the agent token; re-registering');
    clearState(this.config.dataDir);
    this.state = { ...this.state, token: null, agentId: null };
    await this.ensureConnected();
  }

  private async postReport(
    method: 'PATCH' | 'POST',
    path: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.state.token !== null) {
      headers.authorization = `Bearer ${this.state.token}`;
    }

    const response = await fetch(`${this.config.server}${path}`, {
      method,
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Report to ${path} failed (HTTP ${response.status})${text === '' ? '' : `: ${text}`}`);
    }
    await discardBody(response);
  }
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Best effort.
  }
}

function rawDataToString(data: unknown): string | null {
  if (typeof data === 'string') return data;
  if (data instanceof Buffer) return data.toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (Array.isArray(data)) {
    const buffers: Buffer[] = [];
    for (const item of data) {
      if (!(item instanceof Buffer)) return null;
      buffers.push(item);
    }
    return Buffer.concat(buffers).toString('utf8');
  }
  return null;
}
import { backendReady } from '../core/platform';
