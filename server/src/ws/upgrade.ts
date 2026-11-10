import type { IncomingMessage, Server } from 'node:http';
import type { Socket } from 'node:net';
import type { WebSocketServer } from 'ws';

/**
 * Dispatch upgrade requests to the matching WebSocket server.
 *
 * Both servers are created with `noServer: true` and routed here because the
 * platform's built-in `ws` implementation cannot handle two WebSocketServer
 * instances attached to the same HTTP server: the second instance's upgrade
 * listener crashes during the handshake.
 */
export function installWebSocketUpgradeDispatcher(
  server: Server,
  userWss: WebSocketServer,
  agentWss: WebSocketServer,
): void {
  server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    const path = (req.url ?? '').split('?')[0];

    if (path === '/ws') {
      userWss.handleUpgrade(req, socket, head, (ws) => userWss.emit('connection', ws, req));
      return;
    }

    if (path === '/ws/agent') {
      agentWss.handleUpgrade(req, socket, head, (ws) => agentWss.emit('connection', ws, req));
      return;
    }

    socket.destroy();
  });
}
