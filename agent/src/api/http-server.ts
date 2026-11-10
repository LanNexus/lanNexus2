import { randomUUID } from 'node:crypto';
import { VERSION, loadState, type AgentConfig } from '../config';
import type { AgentLogger } from '../logger';
import { appendJob, isInstalled, type Job, type JobOperation } from '../core/jobs';

export interface HttpServerHandle {
  stop(): void;
}

const TRIGGER_PATH = /^\/game-servers\/([^/]+)\/(install|uninstall|start|stop)$/;

/**
 * Start the agent HTTP API on 0.0.0.0. The API is unauthenticated and intended
 * for trusted LAN use only.
 */
export function startHttpServer(config: AgentConfig, logger: AgentLogger): HttpServerHandle {
  const server = Bun.serve({
    hostname: '0.0.0.0',
    port: config.port,
    fetch(request) {
      const url = new URL(request.url);

      if (request.method === 'GET' && url.pathname === '/health') {
        const state = loadState(config.dataDir);
        return jsonResponse({
          status: 'ok',
          name: config.name,
          version: VERSION,
          agentId: state?.agentId ?? null,
          uptime: Math.floor(process.uptime()),
        });
      }

      const match = TRIGGER_PATH.exec(url.pathname);
      const gameServerId = match?.[1];
      const operation = match?.[2];

      if (request.method === 'POST' && gameServerId !== undefined && operation !== undefined) {
        return handleTrigger(request, config, logger, gameServerId, operation as JobOperation);
      }

      return jsonResponse({ message: 'Not found', code: 'NOT_FOUND' }, 404);
    },
  });

  logger.info(`Agent HTTP API listening on 0.0.0.0:${server.port}`);

  return {
    stop(): void {
      try {
        server.stop(true);
      } catch {
        // Best effort.
      }
    },
  };
}

async function handleTrigger(
  request: Request,
  config: AgentConfig,
  logger: AgentLogger,
  gameServerId: string,
  operation: JobOperation,
): Promise<Response> {
  const payload = await readJsonObject(request);
  if (payload === null) {
    return jsonResponse({ message: 'Request body must be a JSON object', code: 'BAD_REQUEST' }, 400);
  }

  if (operation === 'install' && isInstalled(config.dataDir, gameServerId)) {
    return jsonResponse({ message: 'Game server already installed', code: 'BAD_REQUEST' }, 400);
  }

  const job: Job = {
    id: randomUUID(),
    gameServerId,
    operation,
    payload,
    receivedAt: new Date().toISOString(),
    status: 'pending',
  };

  try {
    appendJob(config.dataDir, job);
  } catch (error) {
    logger.error('Failed to persist the job', error);
    return jsonResponse({ message: 'Failed to store the job', code: 'INTERNAL_ERROR' }, 500);
  }

  logger.info(`Accepted ${operation} job ${job.id} for game server ${gameServerId}`);
  return jsonResponse({ accepted: true, jobId: job.id }, 202);
}

const MAX_BODY_BYTES = 1_000_000;

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const contentLength = Number(request.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) return null;

  const reader = request.body?.getReader();
  if (!reader) return null;

  const decoder = new TextDecoder();
  let text = '';
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } catch {
    return null;
  }

  if (text.trim() === '') return null;

  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
