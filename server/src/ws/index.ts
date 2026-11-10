import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'node:http';
import { resolveRequestSession } from '@/auth/request-session';
import { UnauthorizedError } from '@/shared/errors';
import { logger } from '@/shared/utils/logger';
import type { WSEvent } from './events';
import type { AuthenticatedSocket } from './types';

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
    ? new WebSocketServer({ server, path: '/ws' })
    : new WebSocketServer({ noServer: true });
  const currentServer = wss;

  wss.on('connection', (ws: WebSocket, req) => {
    const authenticateSocket = async () => {
      const { user } = await resolveRequestSession(req.headers);
      if (ws.readyState !== WebSocket.OPEN) return;
      const socket = ws as AuthenticatedSocket;
      socket.user = user;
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
      socket.send(JSON.stringify({ type: 'connection:ready', payload: {} }));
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

  wss.on('close', () => {
    clearInterval(interval);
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

  wss.clients.forEach((ws) => {
    const socket = ws as AuthenticatedSocket;
    // Only send to authenticated, open connections
    if (socket.readyState === WebSocket.OPEN && socket.user) {
      if (options.roles && !options.roles.includes(socket.user.role)) return;
      ws.send(message);
    }
  });
}
