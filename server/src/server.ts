import { createServer } from 'node:http';
import { createApp } from '@/app';
import { initWebSocketServer } from '@/ws';
import { initAgentWebSocketServer } from '@/ws/agent';
import { installWebSocketUpgradeDispatcher } from '@/ws/upgrade';
import { env } from '@/config';
import { startUdpDiscovery } from '@/discovery/udp';
import { logger } from '@/shared/utils/logger';
import { version } from '../package.json';
import { getSignInBranding } from '@/modules/admin/branding';
import { startReadinessCoordinator, stopReadinessCoordinator } from '@/modules/servers/servers.readiness';

const app = createApp();
const server = createServer(app);

// Initialize WebSocket servers on the same HTTP server. Both are created with
// `noServer` and share one upgrade dispatcher (see ws/upgrade.ts).
const userWss = initWebSocketServer();
const agentWss = initAgentWebSocketServer();
installWebSocketUpgradeDispatcher(server, userWss, agentWss);

// Bun terminates the process on unhandled rejections by default. Log them
// instead so a stray async error cannot take the API down.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

// An uncaught exception leaves the process in an unknown state. Log it and
// shut down so a supervisor can restart cleanly.
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  server.close(() => process.exit(1));
  setTimeout(() => process.exit(1), 5000).unref();
});

server.listen(env.PORT, async () => {
  startReadinessCoordinator();
  server.once('close', stopReadinessCoordinator);
  console.log(`Server running on http://localhost:${env.PORT}${env.API_PREFIX}`);

  if (env.UDP_DISCOVERY_ENABLED) {
    try {
      const discovery = await startUdpDiscovery({
        protocol: 'http',
        port: env.PORT,
        get serverName() { return getSignInBranding().serverName; },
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
