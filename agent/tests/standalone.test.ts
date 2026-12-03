import { expect, test } from 'bun:test';
import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const lanBinary = process.env.AGENT_TEST_LAN_BINARY;
const standardBinary = process.env.AGENT_TEST_BINARY;

test.each([
  { name: 'LAN build without a flag', binary: lanBinary, args: [], optIn: false, enabled: true },
  { name: 'standard build with the flag', binary: standardBinary, args: ['--allow-insecure-execution'], optIn: false, enabled: true },
  { name: 'standard build with a persistent opt-in', binary: standardBinary, args: [], optIn: true, enabled: true },
  { name: 'standard build with default settings', binary: standardBinary, args: [], optIn: false, enabled: false },
].filter(testCase => testCase.binary))('$name advertises the expected HTTP lifecycle capability', async ({ binary, args, optIn, enabled }) => {
  if (!binary) throw new Error('Missing standalone executable');
  const root = await mkdtemp(join(tmpdir(), 'standalone agent '));
  const executable = join(root, basename(binary));
  let registeredName: unknown;
  let advertisedCapabilities: unknown;
  let commandAccepted: unknown;
  let installStatus: { isInstalled?: boolean; installStatus?: string } | undefined;
  const controller = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request, server) {
      switch (new URL(request.url).pathname) {
        case '/ws/agent':
          if (server.upgrade(request)) return;
          return new Response(null, { status: 400 });
        case '/api/v1/agents/register':
          registeredName = (await request.json() as { name: string }).name;
          return Response.json({
            token: 'test-token',
            agent: { id: 7, name: registeredName, os: process.platform, ip: '127.0.0.1' },
          });
        case '/api/v1/servers/42/install-status':
          installStatus = await request.json() as typeof installStatus;
          return Response.json({});
        default:
          return new Response(null, { status: 404 });
      }
    },
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ type: 'agent:hello', payload: { agentId: 7 } }));
      },
      message(ws, raw) {
        const message = JSON.parse(String(raw));
        if (message.type === 'agent:log') {
          ws.send(JSON.stringify({ type: 'agent:log:ack', payload: { eventId: message.payload.eventId } }));
        }
        if (message.type === 'agent:command:ack') commandAccepted = message.payload.accepted;
        if (message.type !== 'agent:hello') return;
        advertisedCapabilities = message.payload.capabilities;
        if (!Array.isArray(advertisedCapabilities) || !advertisedCapabilities.includes('lifecycle:v1')) return;
        const now = Date.now();
        ws.send(JSON.stringify({
          type: 'agent:command',
          payload: {
            version: 1, commandId: crypto.randomUUID(), agentId: 7, serverId: 42,
            operation: 'install', issuedAt: now, expiresAt: now + 30_000,
            input: {
              game_server_id: 42,
              install_script: `
                if (process.env.AGENT_NAME || process.env.AGENT_TEST_SECRET || process.env.AGENT_TEST_WORKER_DOTENV) {
                  throw new Error('An agent or instance environment variable leaked into the worker');
                }
                await createFile(installPath, 'standalone.cfg', [process.execPath]);
              `,
            },
          },
        }));
      },
    },
  });
  let agent: ReturnType<typeof Bun.spawn> | undefined;
  try {
    await copyFile(resolve(binary), executable);
    const settings = 'AGENT_NAME=Standalone Agent Test\n' + (optIn ? 'AGENT_ALLOW_INSECURE_EXECUTION=true\n' : '');
    await Bun.write(join(root, '.env'), settings);

    const origin = controller.url.origin;
    const namespace = new Bun.CryptoHasher('sha256').update(origin).digest('hex');
    const installRoot = join(root, 'data', 'instances', namespace, '7', '42');
    await mkdir(installRoot, { recursive: true });
    await Bun.write(join(installRoot, '.env'), 'AGENT_TEST_WORKER_DOTENV=must-not-load\n');

    const portReservation = Bun.serve({ hostname: '0.0.0.0', port: 0, fetch: () => new Response() });
    const port = String(portReservation.port);
    portReservation.stop(true);
    const env: NodeJS.ProcessEnv = { ...process.env, AGENT_TEST_SECRET: 'must-not-inherit' };
    delete env.AGENT_NAME;
    delete env.AGENT_TOKEN;
    delete env.AGENT_ALLOW_INSECURE_EXECUTION;
    agent = Bun.spawn([
      executable, '--server', origin, '--data-dir', 'data',
      '--port', port, ...args,
    ], { cwd: tmpdir(), env, stdout: 'inherit', stderr: 'inherit' });
    const deadline = Date.now() + 15_000;
    while ((advertisedCapabilities === undefined || (enabled && (!installStatus || commandAccepted === undefined))) &&
      agent.exitCode === null && Date.now() < deadline) {
      await Bun.sleep(25);
    }

    expect(registeredName).toBe('Standalone Agent Test');
    if (!enabled) {
      expect(advertisedCapabilities).toEqual([]);
      return;
    }
    expect(advertisedCapabilities).toContain('lifecycle:v1');
    expect(commandAccepted).toBe(true);
    expect(installStatus).toMatchObject({ isInstalled: true, installStatus: 'idle' });
    const workerExecutable = (await Bun.file(join(installRoot, 'standalone.cfg')).text()).trim();
    expect(await realpath(workerExecutable)).toBe(await realpath(executable));
  } finally {
    agent?.kill();
    await agent?.exited;
    controller.stop(true);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 25_000);
