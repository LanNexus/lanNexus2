import { createServer } from 'node:http';
import { createApp } from './app';
import { initWebSocketServer } from './ws';
import { initAgentWebSocketServer } from './ws/agent';
import { installWebSocketUpgradeDispatcher } from './ws/upgrade';
import { env } from './config';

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

server.listen(env.PORT, () => {
  console.log(`Server running on http://localhost:${env.PORT}${env.API_PREFIX}`);
});
