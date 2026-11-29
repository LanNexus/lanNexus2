import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'node:http';
import { resolveRequestSession } from '@/auth/request-session';
import { AppError, UnauthorizedError } from '@/shared/errors';
import { ZodError } from 'zod';
import { logger } from '@/shared/utils/logger';
import type { WSEvent } from './events';
import type { AuthenticatedSocket } from './types';
import { canViewUnpublishedGames } from '@/modules/games/games.access';
import { trackingMessageSchema, sessionsSubscriptionSchema } from '@/modules/play-sessions/play-sessions.validation';
import { querySessions, getSessionStats } from '@/modules/play-sessions/play-sessions.controller';
import { expireGameRuns, trackGameRun } from '@/modules/play-sessions/play-sessions.tracking';
import { TRACKING_GRACE_MS, TRACKING_HEARTBEAT_MS } from '@/modules/play-sessions/play-sessions.duration';
import { hideServerScripts } from '@/modules/servers/servers.resource';
import { ROLES } from '@/shared/permissions';

let wss: WebSocketServer | null = null;

/**
 * Initialize the user-facing WebSocket server. Clients connect to the same
 * port at the /ws path.
 *
 * In production no server is passed: the WSS is created with `noServer` and
 * routed by `installWebSocketUpgradeDispatcher`, which also handles
 * /ws/agent (two WebSocketServer instances cannot share one HTTP server
 * directly). Tests may pass a standalone HTTP server to attach to directly.
 */
export function initWebSocketServer(server?: Server): WebSocketServer {
  wss = server
    ? new WebSocketServer({ server, path: '/ws', maxPayload: 4096 })
    : new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const currentServer = wss;

  wss.on('connection', (ws: WebSocket, req) => {
    const authenticateSocket = async () => {
      const { user, session } = await resolveRequestSession(req.headers);
      if (ws.readyState !== WebSocket.OPEN) return;
      const socket = ws as AuthenticatedSocket;
      socket.user = user;
      socket.sessionKind = session.kind;
    };
    const rejectSocket = (error: unknown) => {
      const socket = ws as AuthenticatedSocket;
      socket.user = undefined;
      if (!(error instanceof UnauthorizedError)) logger.error('WebSocket session validation failed');
      ws.close(error instanceof UnauthorizedError ? 4001 : 1011, 'Session validation failed');
    };
    // Error listeners must exist even when a socket closes during authentication.
    ws.on('error', () => logger.warn('WebSocket connection error'));
    authenticateSocket().then(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const socket = ws as AuthenticatedSocket;
      socket.isAlive = true;
      socket.on('pong', () => {
        socket.isAlive = true;
        // Long-lived sockets must notice revoked sessions and policy changes.
        void authenticateSocket().catch(rejectSocket);
      });
      let pending = Promise.resolve();
      let queued = 0;
      socket.on('message', (data, binary) => {
        if (++queued > 32) {
          socket.close(1008, 'Too many pending tracking messages');
          return;
        }
        pending = pending.then(async () => {
          if (socket.readyState !== WebSocket.OPEN) return;
          let runId: string | undefined;
          try {
            await authenticateSocket();
            if (socket.readyState !== WebSocket.OPEN) return;
            if (binary) throw new Error('Expected a text tracking message');
            const input: unknown = JSON.parse(data.toString());
            if (input && typeof input === 'object' && 'type' in input) {
              if (input.type === 'sessions:subscribe') {
                socket.sessionsQuery = sessionsSubscriptionSchema.parse(input).payload;
                await sendSessionsSnapshot(socket);
                return;
              }
              if (input.type === 'sessions:unsubscribe') {
                socket.sessionsQuery = undefined;
                socket.sessionsRevision = (socket.sessionsRevision ?? 0) + 1;
                return;
              }
            }
            const message = trackingMessageSchema.parse(input);
            runId = message.payload.runId;
            socket.send(JSON.stringify(trackGameRun(socket, message)));
          } catch (error) {
            if (error instanceof UnauthorizedError) {
              rejectSocket(error);
              return;
            }
            const invalid = binary || error instanceof SyntaxError || error instanceof ZodError;
            if (!invalid && !(error instanceof AppError)) logger.error('Game tracking message failed');
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({
                type: 'tracking:error',
                payload: {
                  runId,
                  code: error instanceof AppError ? error.code : invalid ? 'VALIDATION_ERROR' : 'INTERNAL_ERROR',
                  message: error instanceof AppError ? error.message : invalid ? 'Invalid tracking message' : 'Game tracking failed',
                },
              }));
            }
          }
        }).finally(() => { queued--; });
      });
      socket.send(JSON.stringify({
        type: 'connection:ready',
        payload: { tracking: { heartbeatMs: TRACKING_HEARTBEAT_MS, graceMs: TRACKING_GRACE_MS } },
      }));
    }).catch(rejectSocket);
  });

  // Heartbeat interval: terminate dead connections
  const interval = setInterval(() => {
    currentServer.clients.forEach((ws) => {
      const socket = ws as AuthenticatedSocket;
      if (socket.isAlive === false) {
        socket.terminate();
        return;
      }
      socket.isAlive = false;
      socket.ping();
    });
  }, 30000);

  const expireRuns = () => {
    try {
      expireGameRuns();
    } catch (error) {
      logger.error('Failed to expire inactive game runs', { error: error instanceof Error ? error.message : 'Unknown error' });
    }
  };
  expireRuns();
  const trackingInterval = setInterval(expireRuns, 1000);

  wss.on('close', () => {
    clearInterval(interval);
    clearInterval(trackingInterval);
    if (wss === currentServer) wss = null;
  });
  return currentServer;
}

/**
 * Broadcast an event to authenticated WebSocket connections. Fire-and-forget —
 * no await needed from callers. When `options.roles` is given, only users with
 * one of those roles receive the event (used to keep agent data admin-only).
 */
export function broadcast(event: WSEvent, options: { roles?: string[] } = {}): void {
  if (!wss) return;

  const message = JSON.stringify(event);
  let withoutScripts: string | undefined;
  switch (event.type) {
    case 'server:created':
    case 'server:updated':
      withoutScripts = JSON.stringify({ ...event, payload: hideServerScripts(event.payload) });
      break;
    case 'server:ready':
      withoutScripts = JSON.stringify({
        ...event, payload: { ...event.payload, server: hideServerScripts(event.payload.server) },
      });
      break;
  }

  wss.clients.forEach((ws) => {
    const socket = ws as AuthenticatedSocket;
    // Only send to authenticated, open connections
    if (socket.readyState === WebSocket.OPEN && socket.user) {
      if (options.roles && !options.roles.includes(socket.user.role)) return;
      if ((event.type === 'game:created' || event.type === 'game:updated')
        && event.payload.status !== 'Published' && !canViewUnpublishedGames(socket)) {
        // Remove a previously published game without sending its draft content.
        if (event.type === 'game:updated') {
          ws.send(JSON.stringify({ type: 'game:deleted', payload: { id: event.payload.id } }));
        }
        return;
      }
      ws.send(socket.user.role !== ROLES.ADMIN && withoutScripts !== undefined ? withoutScripts : message);
      if (event.type === 'session:started' || event.type === 'session:updated' || event.type === 'session:ended') {
        void sendSessionsSnapshot(socket);
      }
    }
  });
}

async function sendSessionsSnapshot(socket: AuthenticatedSocket): Promise<void> {
  const query = socket.sessionsQuery;
  if (!query) return;
  const revision = (socket.sessionsRevision ?? 0) + 1;
  socket.sessionsRevision = revision;
  try {
    const [sessions, stats] = await Promise.all([querySessions(query), getSessionStats()]);
    if (socket.readyState !== WebSocket.OPEN || socket.sessionsRevision !== revision || !socket.user) return;
    socket.send(JSON.stringify({ type: 'sessions:snapshot', payload: { ...sessions, stats } }));
  } catch (error) {
    logger.error('Failed to publish live game sessions', { error: error instanceof Error ? error.message : 'Unknown error' });
    if (socket.readyState === WebSocket.OPEN && socket.sessionsRevision === revision) {
      socket.send(JSON.stringify({ type: 'sessions:error', payload: { message: 'Could not refresh live game sessions' } }));
    }
  }
}
