import { createServer } from 'node:http';
import { createApp } from './app';
import { initWebSocketServer } from './ws';
import { env } from './config';

const app = createApp();
const server = createServer(app);

// Initialize WebSocket server on the same HTTP server
initWebSocketServer(server);

server.listen(env.PORT, () => {
  console.log(`Server running on http://localhost:${env.PORT}${env.API_PREFIX}`);
});
