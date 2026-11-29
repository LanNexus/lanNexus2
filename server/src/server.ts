import { createServer } from 'node:http';
import { createApp } from '@/app';
import { initWebSocketServer } from '@/ws';
import { initAgentWebSocketServer } from '@/ws/agent';
import { installWebSocketUpgradeDispatcher } from '@/ws/upgrade';
import { env } from '@/config';
import { startUdpDiscovery } from '@/discovery/udp';
import { startMdnsResponder } from '@/discovery/mdns';
import { logger } from '@/shared/utils/logger';
import { version } from '../package.json';
import { getSignInBranding } from '@/modules/admin/branding';
import { startReadinessCoordinator, stopReadinessCoordinator } from '@/modules/servers/servers.readiness';
import { getIntegrationSettings } from '@/modules/integrations/integrations.service';
import { backfillLibraryFileHashes } from '@/modules/library-files/library-files.backfill';
import { startCloudIdentitySync } from '@/modules/cloud/cloud-identity.service';

getIntegrationSettings();
const app = createApp();
const server = createServer((req, res) => {
  // Bun's node:http adapter uses Bun.serve internally (large bodies are already
  // permitted), but socket idle timeouts cannot exceed 255 seconds. Bound the
  // whole upload/response instead, including streaming downloads and processing.
  const deadline = setTimeout(() => {
    res.destroy();
    req.destroy();
  }, env.HTTP_TRANSFER_TIMEOUT_MS);
  deadline.unref();
  const clearDeadline = () => clearTimeout(deadline);
  res.once('finish', clearDeadline);
  res.once('close', clearDeadline);
  app(req, res);
});
server.requestTimeout = env.HTTP_TRANSFER_TIMEOUT_MS;
// Keep the separate short header deadline; it must not limit the body transfer.
server.headersTimeout = Math.min(60000, env.HTTP_TRANSFER_TIMEOUT_MS);
server.setTimeout(0);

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
  server.once('close', startCloudIdentitySync());
  console.log(`Server running on http://localhost:${env.PORT}${env.API_PREFIX}`);

  const hashBackfill = new AbortController();
  server.once('close', () => hashBackfill.abort());
  void backfillLibraryFileHashes(hashBackfill.signal).catch(error => {
    logger.warn('Library file SHA-1 backfill failed', { error: String(error) });
  });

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

  if (env.MDNS_ENABLED) {
    // Register the shutdown hook before awaiting so a close during interface
    // selection or socket setup cannot leak the responder.
    let mdns: Awaited<ReturnType<typeof startMdnsResponder>> | undefined;
    server.once('close', () => {
      void mdns?.close();
    });
    try {
      mdns = await startMdnsResponder({
        hostname: env.MDNS_HOSTNAME,
        domain: env.MDNS_DOMAIN,
        serviceName: env.MDNS_SERVICE_NAME,
        servicePort: env.MDNS_SERVICE_PORT,
        interfaceHint: env.MDNS_INTERFACE,
      });
    } catch (error) {
      logger.warn('mDNS responder unavailable; HTTP server is still running', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
});
