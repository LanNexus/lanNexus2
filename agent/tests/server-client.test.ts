import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ServerClient } from '../src/api/server-client';
import {
  loadState,
  platformLabel,
  wsUrlFromBase,
  type AgentConfig,
  type AgentState,
} from '../src/config';
import { AgentLogger } from '../src/logger';

const dataDir = mkdtempSync(join(tmpdir(), 'agent-client-'));
const logger = new AgentLogger({ dataDir, level: 'error' });

interface ReceivedRequest {
  authorization: string | null;
  body: Record<string, unknown> | null;
}

let received: ReceivedRequest = { authorization: null, body: null };
let mockServer: ReturnType<typeof Bun.serve>;
let mockBaseUrl: string;

beforeAll(() => {
  mockServer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === 'POST' && url.pathname === '/api/v1/agents/register') {
        received.authorization = request.headers.get('authorization');
        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        received.body = body;

        if (body?.name === 'Duplicate Agent') {
          return new Response('conflict', { status: 409 });
        }

        return Response.json({
          agent: { id: 1, name: 'Test Agent', os: 'linux', ip: '127.0.0.1' },
          token: 'issued-token',
        });
      }

      return new Response('not found', { status: 404 });
    },
  });

  mockBaseUrl = `http://127.0.0.1:${mockServer.port}`;
});

afterAll(async () => {
  mockServer.stop(true);
  await logger.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function makeConfig(name = 'Test Agent'): AgentConfig {
  return {
    server: mockBaseUrl,
    port: 3001,
    name,
    token: null,
    ip: '127.0.0.1',
    interval: 60_000,
    logLevel: 'error',
    dataDir,
    root: process.cwd(),
  };
}

function makeState(name = 'Test Agent', token: string | null = null): AgentState {
  return {
    serverUrl: mockBaseUrl,
    token,
    agentId: token === null ? null : 1,
    name,
  };
}

describe('ServerClient.register', () => {
  it('sends the expected registration body and persists the issued token', async () => {
    const config = makeConfig();
    const client = new ServerClient(config, logger, makeState());

    const result = await client.register();

    expect(result.token).toBe('issued-token');
    expect(result.agent.id).toBe(1);
    expect(result.agent.name).toBe('Test Agent');

    expect(received.authorization).toBeNull();
    expect(received.body).toMatchObject({
      name: 'Test Agent',
      os: platformLabel(),
      ip: '127.0.0.1',
      apiPort: 3001,
    });

    const saved = loadState(dataDir);
    expect(saved?.token).toBe('issued-token');
    expect(saved?.agentId).toBe(1);
  });

  it('sends the stored token as a bearer header on re-registration', async () => {
    const config = makeConfig();
    const client = new ServerClient(config, logger, makeState('Test Agent', 'stored-token'));

    await client.register();

    expect(received.authorization).toBe('Bearer stored-token');
  });

  it('throws when the server rejects the name with 409', async () => {
    const config = makeConfig('Duplicate Agent');
    const client = new ServerClient(config, logger, makeState('Duplicate Agent'));

    let caught: unknown;
    try {
      await client.register();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('already exists');
  });
});

describe('wsUrlFromBase', () => {
  it('derives a ws URL from an http base', () => {
    expect(wsUrlFromBase('http://localhost:3000')).toBe('ws://localhost:3000/ws/agent');
  });

  it('derives a wss URL from an https base', () => {
    expect(wsUrlFromBase('https://example.com')).toBe('wss://example.com/ws/agent');
  });

  it('always targets the /ws/agent path', () => {
    expect(wsUrlFromBase('http://localhost:3000/some/path?x=1#frag')).toBe(
      'ws://localhost:3000/ws/agent',
    );
  });
});
