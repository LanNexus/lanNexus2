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
import type { AgentLogger } from '../logger';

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

  constructor(config: AgentConfig, logger: AgentLogger, state: AgentState) {
    this.config = config;
    this.logger = logger;
    this.state = state;
    this.wsUrl = wsUrlFromBase(config.server);
  }

  get agentId(): number | null {
    return this.state.agentId;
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
    });
    this.socket = socket;

    socket.on('open', () => {
      if (this.socket !== socket) return;
      this.reconnectAttempts = 0;
      this.logger.info(`Connected to ${this.wsUrl}`);
      this.sendHello();
      this.flushOutboundQueue();
    });

    socket.on('message', (data) => {
      this.handleMessage(data);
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

  log(level: LogLevel, message: string): void {
    this.send('agent:log', { level, message, timestamp: new Date().toISOString() });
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
    this.closedByUser = true;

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
    };
  }

  private handleMessage(data: unknown): void {
    const text = rawDataToString(data);
    if (text === null) {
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
    if (type === 'agent:hello') {
      const hello = agentHelloPayloadSchema.safeParse(payload);
      if (!hello.success) {
        this.logger.warn('Received an invalid agent:hello message');
        return;
      }
      this.state.agentId = hello.data.agentId;
      saveState(this.config.dataDir, this.state);
      this.logger.info(`Server acknowledged agent ${hello.data.agentId}`);
      return;
    }

    this.logger.debug(`Received WebSocket message: ${type}`);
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
