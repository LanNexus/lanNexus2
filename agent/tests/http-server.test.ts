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

afterAll(() => {
  handle.stop();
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

  it('accepts an install job and appends a pending job', async () => {
    const response = await post(
      '/game-servers/42/install',
      JSON.stringify({ archive: 'http://localhost:3000/uploads/archive.zip' }),
    );
    expect(response.status).toBe(202);

    const body = (await response.json()) as Record<string, unknown>;
    expect(body.accepted).toBe(true);
    expect(typeof body.jobId).toBe('string');

    const jobs = loadJobs(dataDir);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.id).toBe(body.jobId);
    expect(jobs[0]!.gameServerId).toBe('42');
    expect(jobs[0]!.operation).toBe('install');
    expect(jobs[0]!.status).toBe('pending');
  });

  it('accepts a start job', async () => {
    const response = await post('/game-servers/43/start', JSON.stringify({}));
    expect(response.status).toBe(202);

    const body = (await response.json()) as Record<string, unknown>;
    expect(body.accepted).toBe(true);

    const jobs = loadJobs(dataDir);
    expect(jobs.some((job) => job.id === body.jobId && job.operation === 'start')).toBe(true);
  });

  it('returns 404 for an unknown operation', async () => {
    const response = await post('/game-servers/44/bogus', JSON.stringify({}));
    expect(response.status).toBe(404);
  });

  it('returns 404 for an unknown path', async () => {
    const response = await fetch(`${baseUrl}/nope`);
    expect(response.status).toBe(404);
  });

  it('returns 400 for a malformed JSON body', async () => {
    const response = await post('/game-servers/45/install', 'this is not json');
    expect(response.status).toBe(400);

    const body = (await response.json()) as Record<string, unknown>;
    expect(body.code).toBe('BAD_REQUEST');
  });

  it('returns 400 when the game server is already installed', async () => {
    markInstalled(dataDir, '46', true);

    const response = await post('/game-servers/46/install', JSON.stringify({}));
    expect(response.status).toBe(400);

    const body = (await response.json()) as Record<string, unknown>;
    expect(String(body.message)).toContain('already installed');
  });

  it('returns 400 when the body exceeds 1 MB', async () => {
    const response = await post(
      '/game-servers/47/install',
      JSON.stringify({ padding: 'x'.repeat(1_000_001) }),
    );
    expect(response.status).toBe(400);

    const body = (await response.json()) as Record<string, unknown>;
    expect(body.code).toBe('BAD_REQUEST');
  });
});
