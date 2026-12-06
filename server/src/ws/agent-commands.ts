import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { db } from '@/db/client';
import { agents } from '@/db/schema';
import { logger } from '@/shared/utils/logger';

const CAPABILITY = 'lifecycle:v1';
const COMPLETION_CAPABILITY = 'lifecycle:completion:v1';
const MAX_COMMAND_BYTES = 512 * 1024;
const libraryFilesSchema = z.array(z.object({
  id: z.number().int().positive(),
  downloadUrl: z.string().max(8192),
  originalFilename: z.string().min(1),
}).strict());
const inputSchema = z.record(z.unknown()).superRefine((input, ctx) => {
  const issue = (): void => ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid lifecycle input' });
  for (const [key, value] of Object.entries(input)) {
    if (value === null || value === undefined) continue;
    if (['game_server_id', 'pid', 'query_port', 'server_port', 'max_players'].includes(key)) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (key === 'max_players' ? 0 : 1)) issue();
      if (['query_port', 'server_port'].includes(key) && Number(value) > 65535) issue();
    } else if (key === 'recon_port') {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 65535) issue();
    } else if (key === 'recon_password') {
      if (typeof value !== 'string' || value.length > 255) issue();
    } else if (['game_id', 'game_name', 'game_type'].includes(key)) {
      if (typeof value !== 'string' || value.length > 255) issue();
    } else if (key === 'steam_app_id') {
      if (typeof value !== 'string' || !/^[1-9][0-9]{0,9}$/.test(value)) issue();
    } else if (key.endsWith('_script') || ['gamedig_type', 'executable', 'archive', 'archive_checksum'].includes(key)) {
      if (typeof value !== 'string' || value.length > 128 * 1024) issue();
    } else if (key === 'library_files') {
      if (!libraryFilesSchema.safeParse(value).success) issue();
    } else if (!key.endsWith('_blockly') && key !== 'server_config') issue();
  }
});
interface CommandSocket {
  socket: WebSocket;
  agentId: number;
  tokenHash: string;
  capable: boolean;
  reportsCompletion: boolean;
  resolvesJoinLinks: boolean;
}
const connections = new Map<WebSocket, CommandSocket>();
const pending = new Map<string, {
  connection: CommandSocket;
  finish: (result: CommandDeliveryResult) => void;
}>();
const joinLookups = new Map<string, {
  socket: WebSocket;
  finish: (link: string | null) => void;
}>();
type UnavailableReason = 'MISSING_IDENTITY' | 'NO_OPEN_AUTHENTICATED_SOCKET' | 'MISSING_LIFECYCLE_CAPABILITY' | 'MISSING_COMPLETION_CAPABILITY' | 'PENDING_CAPACITY';
export type CommandDeliveryResult =
  | { status: 'accepted' }
  | { status: 'rejected'; code?: string; message?: string }
  | { status: 'unavailable'; reason?: UnavailableReason }
  | { status: 'ambiguous' };

export function registerCommandSocket(socket: WebSocket, agentId: number, tokenHash: string): void {
  connections.set(socket, { socket, agentId, tokenHash, capable: false, reportsCompletion: false, resolvesJoinLinks: false });
}

export function setCommandCapabilities(socket: WebSocket, payload: unknown): void {
  const connection = connections.get(socket);
  if (!connection) return;
  const capabilities = z.object({ capabilities: z.array(z.string().max(100)).max(20) }).safeParse(payload);
  connection.capable = capabilities.success && capabilities.data.capabilities.includes(CAPABILITY);
  connection.reportsCompletion = capabilities.success && capabilities.data.capabilities.includes(COMPLETION_CAPABILITY);
  connection.resolvesJoinLinks = capabilities.success && capabilities.data.capabilities.includes('join-link:v1');
}

export function unregisterCommandSocket(socket: WebSocket): void {
  connections.delete(socket);
  for (const entry of pending.values()) {
    if (entry.connection.socket === socket) entry.finish({ status: 'ambiguous' });
  }
  for (const entry of joinLookups.values()) {
    if (entry.socket === socket) entry.finish(null);
  }
}

export function handleJoinLinkResult(socket: WebSocket, payload: unknown): void {
  const result = z.object({
    requestId: z.string().uuid(),
    link: z.string().max(2048).regex(/^[a-z][a-z\d+.-]*:\/\/[^\s\u0000-\u001f\u007f]+$/i).nullable(),
  }).strict().safeParse(payload);
  if (!result.success) return;
  const entry = joinLookups.get(result.data.requestId);
  if (entry?.socket === socket) entry.finish(result.data.link);
}

export async function requestAgentJoinLink(agentId: number, serverId: number, script: string): Promise<string | null> {
  const agent = db.select({ token: agents.token }).from(agents).where(eq(agents.id, agentId)).get();
  const connection = [...connections.values()].reverse().find(entry =>
    entry.agentId === agentId && entry.tokenHash === agent?.token && entry.resolvesJoinLinks && entry.socket.readyState === WebSocket.OPEN);
  if (!connection || script.length > 128 * 1024) return null;
  const requestId = crypto.randomUUID();
  const message = JSON.stringify({ type: 'agent:join-link:request', payload: { requestId, serverId, script } });
  if (Buffer.byteLength(message) > MAX_COMMAND_BYTES) return null;
  return new Promise(resolve => {
    const finish = (link: string | null) => {
      clearTimeout(timer);
      joinLookups.delete(requestId);
      resolve(link);
    };
    const timer = setTimeout(() => finish(null), 9500);
    joinLookups.set(requestId, { socket: connection.socket, finish });
    try { connection.socket.send(message, error => { if (error) finish(null); }); }
    catch { finish(null); }
  });
}

export function handleCommandAck(socket: WebSocket, payload: unknown): void {
  const ack = z.object({
    version: z.literal(1), commandId: z.string().uuid(), agentId: z.number().int().positive(),
    accepted: z.boolean(), code: z.string().max(100).optional(), message: z.string().max(1000).optional(),
  }).strict().safeParse(payload);
  if (!ack.success) return;
  const entry = pending.get(ack.data.commandId);
  if (!entry || entry.connection.socket !== socket || entry.connection.agentId !== ack.data.agentId) return;
  entry.finish(ack.data.accepted ? { status: 'accepted' } : {
    status: 'rejected', code: ack.data.code, message: ack.data.message,
  });
}

/** One attempt only. A lost acknowledgment is ambiguous and is never replayed. */
export async function deliverAgentCommand(
  agentId: number, serverId: number, operation: 'install' | 'uninstall' | 'start' | 'stop',
  input: Record<string, unknown>, timeoutMs = 15_000, completionCommandId?: string,
): Promise<CommandDeliveryResult> {
  if (!Number.isSafeInteger(agentId) || agentId <= 0 || !Number.isSafeInteger(serverId) || serverId <= 0 ||
      !['install', 'uninstall', 'start', 'stop'].includes(operation) ||
      input.game_server_id !== serverId || !inputSchema.safeParse(input).success) {
    return { status: 'rejected', code: 'INVALID_INPUT' };
  }
  const [agent] = await db.select({ token: agents.token }).from(agents).where(eq(agents.id, agentId)).limit(1);
  const unavailable = (reason: UnavailableReason): CommandDeliveryResult => {
    logger.warn('Lifecycle command unavailable', { agentId, serverId, operation, reason });
    return { status: 'unavailable', reason };
  };
  if (!agent?.token) return unavailable('MISSING_IDENTITY');
  const connection = [...connections.values()].reverse().find(entry =>
    entry.agentId === agentId && entry.tokenHash === agent.token && entry.capable && entry.socket.readyState === WebSocket.OPEN);
  if (!connection) {
    const hasOpenAuthenticatedSocket = [...connections.values()].some(entry =>
      entry.agentId === agentId && entry.tokenHash === agent.token && entry.socket.readyState === WebSocket.OPEN);
    return unavailable(hasOpenAuthenticatedSocket ? 'MISSING_LIFECYCLE_CAPABILITY' : 'NO_OPEN_AUTHENTICATED_SOCKET');
  }
  if (completionCommandId && !connection.reportsCompletion) return unavailable('MISSING_COMPLETION_CAPABILITY');
  if (pending.size >= 1000) return unavailable('PENDING_CAPACITY');
  const commandId = completionCommandId ?? crypto.randomUUID();
  const issuedAt = Date.now();
  const ttl = Math.max(1000, Math.min(timeoutMs, 60_000));
  let message: string;
  try {
    message = JSON.stringify({ type: 'agent:command', payload: {
      version: 1, commandId, agentId, serverId, operation, issuedAt, expiresAt: issuedAt + ttl, input,
    } });
  } catch { return { status: 'rejected', code: 'INVALID_INPUT' }; }
  if (Buffer.byteLength(message) > MAX_COMMAND_BYTES) return { status: 'rejected', code: 'COMMAND_TOO_LARGE' };
  return new Promise(resolve => {
    const timer = setTimeout(() => finish({ status: 'ambiguous' }), ttl);
    const finish = (result: CommandDeliveryResult): void => {
      clearTimeout(timer);
      pending.delete(commandId);
      resolve(result);
    };
    pending.set(commandId, { connection, finish });
    try {
      connection.socket.send(message, error => { if (error) finish({ status: 'ambiguous' }); });
    } catch { finish({ status: 'ambiguous' }); }
  });
}
