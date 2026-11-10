import { WebSocketServer, WebSocket } from 'ws';
import { validateSessionToken, parseSessionCookie } from '../auth/session';
import type { WSEvent } from './events';
import type { AuthenticatedSocket } from './types';

let wss: WebSocketServer | null = null;

/**
 * Initialize the user-facing WebSocket server. Clients connect to the same
 * port at the /ws path. The server is created with `noServer` and routed by
 * `installWebSocketUpgradeDispatcher`, which also handles /ws/agent.
 */
export function initWebSocketServer(): WebSocketServer {
  wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws: WebSocket, req) => {
    // Authenticate via session cookie from the upgrade request
    const token = parseSessionCookie(req.headers.cookie);

    if (!token) {
      ws.close(4001, 'Authentication required');
      return;
    }

    validateSessionToken(token).then((result) => {
      if (!result.session || !result.user) {
        ws.close(4001, 'Invalid session');
        return;
      }

      const socket = ws as AuthenticatedSocket;
      socket.user = result.user;
      socket.isAlive = true;

      // Heartbeat: respond to pings
      socket.on('pong', () => {
        socket.isAlive = true;
      });

      socket.on('close', () => {
        // Connection closed — no cleanup needed beyond GC
      });

      socket.on('error', () => {
        // Error — connection will close
      });
    }).catch(() => {
      ws.close(4001, 'Authentication failed');
    });
  });

  // Heartbeat interval: terminate dead connections
  const interval = setInterval(() => {
    if (!wss) return;
    wss.clients.forEach((ws) => {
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
  });

  return wss;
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
