import { VERSION, loadState, type AgentConfig } from '../config';
import type { AgentLogger } from '../logger';

export interface HttpServerHandle {
  stop(): void;
}

/** Health endpoint only. Lifecycle HTTP requests can never enter the job queue. */
export function startHttpServer(config: AgentConfig, logger: AgentLogger): HttpServerHandle {
  const server = Bun.serve({
    hostname: '0.0.0.0',
    port: config.port,
    fetch(request) {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/health') {
        const state = loadState(config.dataDir);
        return jsonResponse({
          status: 'ok', name: config.name, version: VERSION,
          agentId: state?.agentId ?? null, uptime: Math.floor(process.uptime()),
        });
      }
      if (/^\/game-servers\/[^/]+\/(install|uninstall|start|stop)$/.test(url.pathname)) {
        return jsonResponse({
          message: 'HTTP lifecycle delivery is disabled; use authenticated WebSocket commands',
          code: 'GONE',
        }, 410);
      }
      return jsonResponse({ message: 'Not found', code: 'NOT_FOUND' }, 404);
    },
  });
  logger.info(`Agent HTTP health API listening on 0.0.0.0:${server.port}`);
  return { stop(): void { server.stop(true); } };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
