import { createServer } from 'node:http';
import { createApp } from '@/app';
import { initWebSocketServer } from '@/ws';
import { env } from '@/config';
import { startUdpDiscovery } from '@/discovery/udp';
import { logger } from '@/shared/utils/logger';
import { version } from '../package.json';

const app = createApp();
const server = createServer(app);

// Initialize WebSocket server on the same HTTP server
initWebSocketServer(server);

server.listen(env.PORT, async () => {
  console.log(`Server running on http://localhost:${env.PORT}${env.API_PREFIX}`);

  if (env.UDP_DISCOVERY_ENABLED) {
    try {
      const discovery = await startUdpDiscovery({
        protocol: 'http',
        port: env.PORT,
        serverName: env.SERVER_NAME,
        version,
        maintenance: false,
      });
      server.once('close', () => discovery.close());
    } catch (error) {
      logger.error('UDP discovery unavailable; HTTP server is still running', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
});
