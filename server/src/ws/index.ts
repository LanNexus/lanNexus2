import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { validateSessionToken, parseSessionCookie } from '../auth/session';
import type { WSEvent } from './events';
import type { AuthenticatedSocket } from './types';

let wss: WebSocketServer | null = null;

/**
 * Initialize the WebSocket server on the existing HTTP server.
 * Clients connect to the same port at the /ws path.
 */
export function initWebSocketServer(server: Server): void {
  wss = new WebSocketServer({ server, path: '/ws' });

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
}

/**
 * Broadcast an event to all authenticated WebSocket connections.
 * Fire-and-forget — no await needed from callers.
 */
export function broadcast(event: WSEvent): void {
  if (!wss) return;

  const message = JSON.stringify(event);

  wss.clients.forEach((ws) => {
    const socket = ws as AuthenticatedSocket;
    // Only send to authenticated, open connections
    if (socket.readyState === WebSocket.OPEN && socket.user) {
      ws.send(message);
    }
  });
}
