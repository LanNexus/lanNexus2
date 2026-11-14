import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHttpServer, type HttpServerHandle } from '../src/api/http-server';
import { loadJobs, markInstalled } from '../src/core/jobs';
import { AgentLogger } from '../src/logger';
import type { AgentConfig } from '../src/config';

const dataDir = mkdtempSync(join(tmpdir(), 'agent-http-'));
const logger = new AgentLogger({ dataDir, level: 'error' });

let handle: HttpServerHandle;
let baseUrl: string;

// startHttpServer does not expose the port it was given, so reserve an
// ephemeral port with a throwaway listener and hand it to the agent server.
async function getFreePort(): Promise<number> {
  const probe = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(''),
  });
  const { port } = probe;
  probe.stop(true);
  if (port === undefined) throw new Error('Ephemeral listener did not expose a port');
  return port;
}

beforeAll(async () => {
  const port = await getFreePort();
  const config: AgentConfig = {
    server: 'http://localhost:3000',
    port,
    name: 'Test Agent',
    token: null,
    ip: '127.0.0.1',
    interval: 60_000,
    logLevel: 'error',
    dataDir,
    root: process.cwd(),
  };

  handle = startHttpServer(config, logger);
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  handle.stop();
  await logger.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function post(path: string, body?: string): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
}

describe('agent HTTP API', () => {
  it('GET /health returns 200 with status ok', async () => {
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);

    const body = (await response.json()) as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.name).toBe('Test Agent');
    expect(body.agentId).toBeNull();
    expect(typeof body.uptime).toBe('number');
  });

  for (const operation of ['install', 'uninstall', 'start', 'stop']) {
    it(`rejects retired HTTP ${operation} triggers without queuing work`, async () => {
      const response = await post(`/game-servers/42/${operation}`, JSON.stringify({}));
      expect(response.status).toBe(410);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.accepted).not.toBe(true);
      expect(body.jobId).toBeUndefined();
      expect(loadJobs(dataDir)).toEqual([]);
    });
  }

  it('returns 404 for an unknown operation', async () => {
    const response = await post('/game-servers/44/bogus', JSON.stringify({}));
    expect(response.status).toBe(404);
  });

  it('returns 404 for an unknown path', async () => {
    const response = await fetch(`${baseUrl}/nope`);
    expect(response.status).toBe(404);
  });

  it('does not parse or queue malformed bodies on retired lifecycle routes', async () => {
    const response = await post('/game-servers/45/install', 'this is not json');
    expect(response.status).toBe(410);
    expect(loadJobs(dataDir)).toEqual([]);
  });

  it('rejects retired install routes even when the server is already installed', async () => {
    markInstalled(dataDir, '46', true);

    const response = await post('/game-servers/46/install', JSON.stringify({}));
    expect(response.status).toBe(410);
    expect(loadJobs(dataDir)).toEqual([]);
  });

  it('does not accept oversized bodies as lifecycle work', async () => {
    const response = await post(
      '/game-servers/47/install',
      JSON.stringify({ padding: 'x'.repeat(1_000_001) }),
    );
    expect(response.status).toBe(410);
    expect(loadJobs(dataDir)).toEqual([]);
  });
});
