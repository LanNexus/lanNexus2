import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerWebSocket } from 'bun';
import { Agent } from '../src/core/agent';
import { appendJob, loadJobs } from '../src/core/jobs';
import { AgentLogger, type LogEntry } from '../src/logger';
import { JobRunner } from '../src/core/job-runner';
import { ServerClient } from '../src/api/server-client';
import type { AgentConfig } from '../src/config';
import { createFileRuntime } from '../src/core/script-runtime';
import { lifecycleCommandSchema, type LifecycleCommand } from '../src/api/lifecycle-protocol';

interface Message {
  type: string;
  payload: Record<string, unknown>;
}

const emptyZip = Buffer.alloc(22);
emptyZip.writeUInt32LE(0x06054b50);
const archivePath = '/uploads/servers/archives/empty.zip';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function eventually(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await Bun.sleep(10);
  }
}

/** Real HTTP/WebSocket transport with only the external central service replaced. */
async function startFixture(beforeStart?: (dataDir: string) => void) {
  const dataDir = mkdtempSync(join(tmpdir(), 'agent-lifecycle-'));
  const messages: Message[] = [];
  const reports: Array<{ path: string; body: Record<string, unknown>; authorization: string | null }> = [];
  let socket: ServerWebSocket<undefined> | undefined;
  const central = Bun.serve<undefined>({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request, server) {
      const path = new URL(request.url).pathname;
      if (path === '/ws/agent') {
        expect(request.headers.get('authorization')).toBe('Bearer integration-token');
        if (server.upgrade(request, { data: undefined })) return;
        return new Response('Upgrade failed', { status: 400 });
      }
      if (path === '/api/v1/agents/register') {
        return Response.json({
          agent: { id: 7, name: 'Integration Agent', os: 'linux', ip: '127.0.0.1' },
          token: 'integration-token',
        });
      }
      if (path === archivePath) return new Response(emptyZip);
      reports.push({ path, body: await request.json() as Record<string, unknown>,
        authorization: request.headers.get('authorization') });
      return Response.json({});
    },
    websocket: {
      open(ws) {
        socket = ws;
        ws.send(JSON.stringify({ type: 'agent:hello', payload: { agentId: 7 } }));
      },
      message(ws, raw) {
        const message = JSON.parse(String(raw)) as Message;
        messages.push(message);
        if (message.type === 'agent:log') {
          ws.send(JSON.stringify({ type: 'agent:log:ack', payload: { eventId: message.payload.eventId } }));
        }
      },
    },
  });
  const logger = new AgentLogger({ dataDir, level: 'error', console: false });
  const agent = new Agent({
    server: `http://127.0.0.1:${central.port}`, port: 0, name: 'Integration Agent',
    token: null, ip: '127.0.0.1', interval: 60_000, logLevel: 'error', dataDir,
    root: dataDir, allowInsecureExecution: true,
  }, logger);
  cleanups.push(async () => {
    try { await agent.stop(); } finally {
      central.stop(true);
      if (process.platform === 'win32') Bun.gc(true);
      await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
  beforeStart?.(dataDir);
  await agent.start();
  await eventually(() => messages.some(message => message.type === 'agent:hello'), 'agent handshake');
  return {
    dataDir, messages, reports, logger, origin: `http://127.0.0.1:${central.port}`,
    send(type: string, payload: Record<string, unknown>) {
      if (!socket) throw new Error('Agent socket is not connected');
      socket.send(JSON.stringify({ type, payload }));
    },
  };
}

describe('agent lifecycle integration', () => {
  it('runs two server instances independently on the same agent', async () => {
    const fixture = await startFixture();
    const launch = process.platform === 'win32' ? 'ping -n 60 127.0.0.1 >nul' : 'exec sleep 60';
    const send = (serverId: number, operation: 'install' | 'start' | 'stop') => {
      const commandId = crypto.randomUUID();
      const input: Record<string, unknown> = { game_server_id: serverId };
      if (operation === 'install') input.install_script = `await createFile(installPath, 'instance.txt', ['${serverId}']);`;
      if (operation === 'start') input.play_script = `await runCommand(${JSON.stringify(launch)}, installPath, { detached: true });`;
      fixture.send('agent:command', { version: 1, commandId, agentId: 7, serverId, operation,
        issuedAt: Date.now(), expiresAt: Date.now() + 60_000, input });
      return commandId;
    };
    for (const serverId of [42, 43]) send(serverId, 'install');
    await eventually(() => [42, 43].every(serverId => fixture.reports.some(report =>
      report.path === `/api/v1/servers/${serverId}/install-status` && report.body.isInstalled === true)), 'both installs');
    for (const serverId of [42, 43]) send(serverId, 'start');
    await eventually(() => [42, 43].every(serverId => fixture.reports.some(report =>
      report.path === `/api/v1/servers/${serverId}/run-status` && report.body.status === 'running')), 'both running processes');
    const running = fixture.reports.filter(report => report.body.status === 'running');
    expect(running[0]?.body.pid).not.toBe(running[1]?.body.pid);
    send(42, 'stop');
    await eventually(() => fixture.reports.some(report => report.path === '/api/v1/servers/42/run-status' &&
      report.body.status === 'stopped'), 'first instance stopped');
    expect(fixture.reports.some(report => report.path === '/api/v1/servers/43/run-status' &&
      report.body.status === 'stopped')).toBe(false);
    send(43, 'stop');
    await eventually(() => fixture.reports.some(report => report.path === '/api/v1/servers/43/run-status' &&
      report.body.status === 'stopped'), 'second instance stopped');
  }, 20_000);

  it('executes a WebSocket lifecycle command and reports its result with agent authentication', async () => {
    const fixture = await startFixture();
    const send = (operation: string, input: Record<string, unknown> = {}) => {
      const commandId = crypto.randomUUID();
      const now = Date.now();
      fixture.send('agent:command', { version: 1, commandId, agentId: 7, serverId: 42, operation,
        issuedAt: now, expiresAt: now + 60_000, input: { game_server_id: 42, ...input } });
      return commandId;
    };
    for (const operation of ['start', 'stop']) {
      const rejected = send(operation);
      await eventually(() => fixture.messages.some(message => message.type === 'agent:command:ack' &&
        message.payload.commandId === rejected && message.payload.accepted === false &&
        message.payload.code === 'NOT_INSTALLED'), `${operation} rejection before install`);
    }
    expect(fixture.reports).toEqual([]);
    send('install', { archive: fixture.origin + archivePath,
      archive_checksum: new Bun.CryptoHasher('sha256').update(emptyZip).digest('hex') });
    await eventually(() => fixture.reports.some(report => report.body.isInstalled === true), 'completed install');
    const commandId = crypto.randomUUID();
    fixture.send('agent:command', {
      version: 1, commandId, agentId: 7, serverId: 42, operation: 'stop',
      issuedAt: Date.now(), expiresAt: Date.now() + 60_000,
      input: { game_server_id: 42, stop_script:
        `await createFile(installPath, 'transport.cfg', ['saved']); console.log('transport-worker-marker');` },
    });
    await eventually(() => fixture.messages.some(message => message.type === 'agent:command:ack' &&
      message.payload.commandId === commandId), 'durable acceptance acknowledgment');
    expect(fixture.messages.find(message => message.type === 'agent:command:ack' &&
      message.payload.commandId === commandId)?.payload.accepted).toBe(true);
    await eventually(() => fixture.reports.some(report => report.path.endsWith('/run-status')),
      'worker status delivered to controller');
    expect(fixture.reports.filter(report => report.path.endsWith('/run-status'))).toEqual([{ path: '/api/v1/servers/42/run-status',
      body: { status: 'stopped', pid: null, completedCommandId: commandId }, authorization: 'Bearer integration-token' }]);
    await eventually(() => fixture.messages.some(message => message.type === 'agent:log' &&
      String(message.payload.message).includes('transport-worker-marker')), 'worker stdout delivered to controller');
  }, 15_000);

  for (const reason of ['expired', 'wrong-agent'] as const) {
    it(`rejects ${reason} WebSocket commands before executing or reporting lifecycle work`, async () => {
      const fixture = await startFixture();
      const now = Date.now();
      const commandId = crypto.randomUUID();
      fixture.send('agent:command', {
        version: 1, commandId, agentId: reason === 'wrong-agent' ? 8 : 7, serverId: 42,
        operation: 'install', issuedAt: now - 30_000,
        expiresAt: reason === 'expired' ? now - 1 : now + 30_000,
        input: { game_server_id: 42, install_script:
          `await createFile(installPath, 'rejected-command-executed', ['unsafe']);` },
      });
      // Wrong-agent commands are intentionally ignored, not acknowledged under
      // another identity. A subsequent expired command is a transport barrier.
      const barrierId = reason === 'wrong-agent' ? crypto.randomUUID() : commandId;
      if (reason === 'wrong-agent') fixture.send('agent:command', {
        version: 1, commandId: barrierId, agentId: 7, serverId: 42, operation: 'stop',
        issuedAt: now - 30_000, expiresAt: now - 1, input: { game_server_id: 42 },
      });
      await eventually(() => fixture.messages.some(message => message.type === 'agent:command:ack' &&
        message.payload.commandId === barrierId), `${reason} command barrier`);
      const ack = fixture.messages.find(message => message.type === 'agent:command:ack' &&
        message.payload.commandId === barrierId)!;
      expect(ack.payload.accepted).toBe(false);
      if (reason === 'wrong-agent') expect(fixture.messages.some(message =>
        message.type === 'agent:command:ack' && message.payload.commandId === commandId)).toBe(false);
      expect(fixture.reports).toEqual([]);
      expect(loadJobs(fixture.dataDir)).toEqual([]);
    });
  }

  it('never executes legacy pending HTTP jobs when the agent starts', async () => {
    const fixture = await startFixture(dataDir => appendJob(dataDir, {
      id: crypto.randomUUID(), gameServerId: '42', operation: 'install',
      receivedAt: new Date().toISOString(), status: 'pending',
      payload: { install_script: `await createFile(${JSON.stringify(dataDir)}, 'legacy-executed', ['unsafe']);` },
    }));
    fixture.logger.info('legacy-startup-barrier');
    await eventually(() => fixture.messages.some(message =>
      message.type === 'agent:log' && String(message.payload.message).includes('legacy-startup-barrier')),
    'startup log delivery');
    expect(await Bun.file(join(fixture.dataDir, 'legacy-executed')).exists()).toBe(false);
    expect(loadJobs(fixture.dataDir)).toHaveLength(1);
    expect(loadJobs(fixture.dataDir)[0]?.status).toBe('pending');
    expect(fixture.reports).toEqual([]);
  });

  it('forwards below-threshold logs with error context and original timestamps', async () => {
    const fixture = await startFixture();
    const before = Date.now();
    fixture.logger.debug('integration-debug-marker', new Error('integration-stack-marker'));
    await eventually(() => fixture.messages.some(message => message.type === 'agent:log' &&
      String(message.payload.message).includes('integration-debug-marker')), 'debug log delivery');
    const log = fixture.messages.find(message => message.type === 'agent:log' &&
      String(message.payload.message).includes('integration-debug-marker'))!;
    expect(log.payload.level).toBe('debug');
    expect(String(log.payload.message)).toContain('integration-stack-marker');
    expect(String(log.payload.message)).toContain('Error');
    expect(Date.parse(String(log.payload.timestamp))).toBeGreaterThanOrEqual(before);
    expect(Date.parse(String(log.payload.timestamp))).toBeLessThanOrEqual(Date.now());
    expect(log.payload.eventId).toEqual(expect.any(String));
  });
});

describe('lifecycle worker execution through authenticated reports', () => {
  function runnerFixture(installed = true) {
    const dataDir = mkdtempSync(join(tmpdir(), 'agent-worker-test-'));
    const logs: LogEntry[] = [];
    const reports: Array<{ path: string; body: Record<string, unknown> }> = [];
    const archive = new Uint8Array(22);
    archive.set([0x50, 0x4b, 0x05, 0x06]);
    const central = Bun.serve({ hostname: '127.0.0.1', port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname === '/uploads/servers/archives/test.zip') return new Response(archive);
        expect(request.headers.get('authorization')).toBe('Bearer worker-test-token');
        reports.push({ path: new URL(request.url).pathname,
          body: await request.json() as Record<string, unknown> });
        return Response.json({});
      },
    });
    const config: AgentConfig = { server: `http://127.0.0.1:${central.port}`, dataDir,
      root: dataDir, name: 'Worker Test', port: 0, token: 'worker-test-token',
      ip: '127.0.0.1', interval: 60_000, logLevel: 'error', allowInsecureExecution: true };
    const logger = new AgentLogger({ dataDir, level: 'error', console: false });
    logger.setSink(entry => logs.push(entry));
    const client = new ServerClient(config, logger, { serverUrl: config.server,
      agentId: 7, token: 'worker-test-token', name: config.name });
    const runner = new JobRunner(config, logger, client);
    if (installed) {
      const namespace = new Bun.CryptoHasher('sha256').update(config.server).digest('hex');
      mkdirSync(join(dataDir, 'instances', namespace, '7', '42'), { recursive: true });
      using journal = new Database(join(dataDir, 'authenticated-lifecycle.sqlite'));
      journal.query('INSERT INTO installed VALUES (?,?,?)').run(namespace, 7, 42);
    }
    cleanups.push(async () => {
      try { await runner.close(); } finally {
        client.close();
        await logger.close();
        central.stop(true);
        if (process.platform === 'win32') Bun.gc(true);
        await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }
    });
    function command(operation: LifecycleCommand['operation'], input: Record<string, unknown> = {}): LifecycleCommand {
      return lifecycleCommandSchema.parse({ version: 1, commandId: crypto.randomUUID(),
        agentId: 7, serverId: 42, operation, issuedAt: Date.now(), expiresAt: Date.now() + 60_000,
        input: { game_server_id: 42, ...input } });
    }
    const finished = (id: string) => logs.some(entry => entry.message.includes(`job=${id}`) &&
      (entry.message.endsWith(' completed') || entry.message.endsWith(' failed')));
    return { dataDir, runner, command, logs, reports, finished,
      archiveUrl: `${config.server}/uploads/servers/archives/test.zip`,
      archiveChecksum: new Bun.CryptoHasher('sha256').update(archive).digest('hex') };
  }

  it.skipIf(process.platform !== 'win32')('Windows Bun worker runs cmd.exe and stops its process tree', async () => {
    const fixture = runnerFixture();
    const shell = fixture.command('stop', { stop_script:
      `await runCommand('echo shell-marker > "shell output.txt"', installPath);` });
    expect((await fixture.runner.accept(shell)).accepted).toBe(true);
    await eventually(() => fixture.finished(shell.commandId), 'Windows Bun worker completion');
    const instance = join(fixture.dataDir, 'instances', new Bun.CryptoHasher('sha256')
      .update(new URL(fixture.archiveUrl).origin).digest('hex'), '7', '42');
    expect((await Bun.file(join(instance, 'shell output.txt')).text()).trim()).toBe('shell-marker');

    const consoleWindow = fixture.command('stop', { stop_script:
      `await runCommand('echo unsupported', installPath, { consoleWindow: true });` });
    expect((await fixture.runner.accept(consoleWindow)).accepted).toBe(true);
    await eventually(() => fixture.finished(consoleWindow.commandId), 'unsupported console option');
    expect(fixture.logs.some(entry => entry.message.includes(`job=${consoleWindow.commandId}`) &&
      entry.line.includes('consoleWindow is unsupported'))).toBe(true);

    const start = fixture.command('start', { play_script:
      `await runCommand('ping -n 60 127.0.0.1 >nul', installPath, { detached: true });` });
    expect((await fixture.runner.accept(start)).accepted).toBe(true);
    await eventually(() => fixture.reports.some(report => report.body.status === 'running'), 'Windows managed shell process');
    const stop = fixture.command('stop');
    expect((await fixture.runner.accept(stop)).accepted).toBe(true);
    await eventually(() => fixture.finished(stop.commandId), 'Windows process-tree termination');
    await eventually(() => fixture.reports.some(report => report.path.endsWith('/run-status') &&
      report.body.status === 'stopped' && report.body.pid === null), 'Windows stopped status');
    expect(fixture.logs.filter(entry => entry.level === 'error' &&
      entry.message.includes('Windows process-tree termination failed')).map(entry => entry.line)).toEqual([]);
  }, 30_000);

  it.skipIf(process.platform !== 'win32')('Windows run launches through cmd with literal key/value arguments and the install working directory', async () => {
    const fixture = runnerFixture();
    const setup = fixture.command('stop', { stop_script: `await createFile(installPath, 'setup', []);` });
    await fixture.runner.accept(setup);
    await eventually(() => fixture.finished(setup.commandId), 'Windows run fixture setup');
    const instance = join(fixture.dataDir, 'instances', new Bun.CryptoHasher('sha256')
      .update(new URL(fixture.archiveUrl).origin).digest('hex'), '7', '42');
    await copyFile(process.execPath, join(instance, 'argument probe.exe'));
    await Bun.write(join(instance, 'probe.ts'), `
      await Bun.write('arguments.json', JSON.stringify({
        args: process.argv.slice(2), cwd: process.cwd(), pid: process.pid
      }));
      setInterval(() => {}, 1000);
    `);
    const params = {
      'probe.ts': '', '+config': '@HOME@/ServerConfigs/_serverSettings.con',
      '+mapList': '@HOME@/ServerConfigs/_mapList.con', '+modPath': 'mods/bf2', '+ignoreAsserts': '1',
      '--spaces': 'two words', '--quotes': 'literal "quote"', '--trailing': 'C:\\folder\\',
      '--literal': '%USERPROFILE% !HOME! & echo injected > injected.txt | < > ^ ( )',
      '--unicode': 'Unicode \u96ea',
    };
    const start = fixture.command('start', { play_script:
      `await run('argument probe.exe', ${JSON.stringify(params)});` });
    expect((await fixture.runner.accept(start)).accepted).toBe(true);
    await eventually(() => fixture.reports.some(report => report.body.status === 'running'), 'Windows run shell start');
    await eventually(() => existsSync(join(instance, 'arguments.json')), 'Windows run argument output');
    const result = await Bun.file(join(instance, 'arguments.json')).json() as {
      args: string[]; cwd: string; pid: number;
    };
    expect(result.args).toEqual(Object.entries(params).slice(1).flatMap(([key, value]) => [key, value]));
    expect(result.cwd.toLowerCase()).toBe(instance.toLowerCase());
    const running = fixture.reports.find(report => report.body.status === 'running')!;
    expect(running.body.pid).not.toBe(result.pid);
    expect(await Bun.file(join(instance, 'injected.txt')).exists()).toBe(false);
    const stop = fixture.command('stop');
    await fixture.runner.accept(stop);
    await eventually(() => fixture.finished(stop.commandId), 'Windows run shell stop');
    expect(() => process.kill(result.pid, 0)).toThrow();
    expect(fixture.logs.filter(entry => entry.level === 'error').map(entry => entry.line)).toEqual([]);
    const failed = fixture.command('stop', { stop_script:
      `await run('argument probe.exe', '--eval "process.exit(7)"');` });
    await fixture.runner.accept(failed);
    await eventually(() => fixture.finished(failed.commandId), 'Windows run nonzero shell exit');
    expect(fixture.logs.some(entry => entry.message.includes(`job=${failed.commandId}`) &&
      entry.line.includes('Process exited with code 7'))).toBe(true);
  }, 30_000);

  it('reports successful install and uninstall with the correct installed flags', async () => {
    const fixture = runnerFixture(false);
    const install = fixture.command('install', { archive: fixture.archiveUrl,
      archive_checksum: fixture.archiveChecksum,
      install_script: `await createFile(installPath, 'server.cfg', ['port=' + port]);` });
    expect((await fixture.runner.accept(install)).accepted).toBe(true);
    await eventually(() => fixture.finished(install.commandId), 'install completion');
    await eventually(() => fixture.reports.some(report => report.path.endsWith('/install-status') &&
      report.body.isInstalled === true && report.body.installStatus === 'idle'), 'successful install report delivery');
    expect(fixture.reports.at(-1)).toEqual({ path: '/api/v1/servers/42/install-status',
      body: { isInstalled: true, installStatus: 'idle' } });
    const uninstall = fixture.command('uninstall');
    await fixture.runner.accept(uninstall);
    await eventually(() => fixture.finished(uninstall.commandId), 'uninstall completion');
    await eventually(() => fixture.reports.some(report => report.path.endsWith('/install-status') &&
      report.body.isInstalled === false && report.body.installStatus === 'idle'), 'successful uninstall report delivery');
    expect(fixture.reports.at(-1)).toEqual({ path: '/api/v1/servers/42/install-status',
      body: { isInstalled: false, installStatus: 'idle', completedCommandId: uninstall.commandId } });
  }, 15_000);

  it('runs generated file functions exactly once even when a command is delivered twice', async () => {
    const fixture = runnerFixture();
    const command = fixture.command('stop', { stop_script: `
      await createFolder(installPath, 'config');
      await createFile(installPath, 'once.txt', ['initial']);
      await appendFile(installPath, 'once.txt', ['-executed']);
      await runCommand('cat once.txt', installPath);
    ` });
    expect((await fixture.runner.accept(command)).accepted).toBe(true);
    expect(await fixture.runner.accept(command)).toMatchObject({ accepted: true, code: 'DUPLICATE' });
    await eventually(() => fixture.finished(command.commandId), 'generated script completion');
    await eventually(() => fixture.reports.some(report => report.path.endsWith('/run-status') &&
      report.body.status === 'stopped' && report.body.pid === null), 'generated script stopped report delivery');
    expect(fixture.logs.filter(entry => entry.message.includes('stdout: initial-executed'))).toHaveLength(1);
    expect(fixture.reports).toEqual([{ path: '/api/v1/servers/42/run-status',
      body: { status: 'stopped', pid: null, completedCommandId: command.commandId } }]);
    expect(await fixture.runner.accept({ ...command, input: { ...command.input, stop_script: 'throw 1;' } }))
      .toMatchObject({ accepted: false, code: 'COMMAND_CONFLICT' });
  }, 15_000);

  it('captures child stdout and stderr and reports a failed install instead of success', async () => {
    const fixture = runnerFixture();
    // Stop commands exercise process failure without requiring a downloadable archive.
    const command = fixture.command('stop', { stop_script:
      `await runCommand('printf stdout-marker; printf stderr-marker >&2; exit 7', installPath);` });
    await fixture.runner.accept(command);
    await eventually(() => fixture.finished(command.commandId), 'failing process completion');
    await eventually(() => fixture.reports.length > 0, 'failure status report');
    expect(fixture.logs.some(entry => entry.message.includes('stdout: stdout-marker'))).toBe(true);
    expect(fixture.logs.some(entry => entry.message.includes('stderr: stderr-marker'))).toBe(true);
    expect(fixture.logs.some(entry => entry.level === 'error' &&
      entry.message.includes(`job=${command.commandId}`) && entry.line.includes('code 7'))).toBe(true);
    expect(fixture.reports.at(-1)?.body).toEqual({ status: 'stopped', pid: null, failedCommandId: command.commandId });

    const install = fixture.command('install');
    await fixture.runner.accept(install);
    await eventually(() => fixture.finished(install.commandId), 'invalid install failure');
    await eventually(() => fixture.reports.some(report => report.path.endsWith('/install-status')),
      'failed install status report');
    expect(fixture.reports.at(-1)).toEqual({ path: '/api/v1/servers/42/install-status',
      body: { isInstalled: false, installStatus: 'failed' } });
  }, 15_000);

  it('reports a managed process running, then stopped after an explicit stop', async () => {
    const fixture = runnerFixture();
    const launch = process.platform === 'win32' ? 'ping -n 60 127.0.0.1 >nul' : 'exec sleep 60';
    const start = fixture.command('start', { play_script: `await runCommand(${JSON.stringify(launch)}, installPath, { detached: true });` });
    await fixture.runner.accept(start);
    await eventually(() => fixture.reports.some(report => report.body.status === 'running'), 'running report');
    const running = fixture.reports.find(report => report.body.status === 'running')!;
    expect(running.body.pid).toEqual(expect.any(Number));
    const stop = fixture.command('stop');
    await fixture.runner.accept(stop);
    await eventually(() => fixture.finished(stop.commandId), 'stop completion');
    await eventually(() => fixture.reports.some(report => report.path.endsWith('/run-status') &&
      report.body.status === 'stopped' && report.body.pid === null), 'explicit stop report delivery');
    expect(fixture.reports.at(-1)?.body).toEqual({ status: 'stopped', pid: null, completedCommandId: stop.commandId });
  }, 15_000);

  it('bounds output chunks and total output without blocking a noisy child', async () => {
    const fixture = runnerFixture();
    const command = fixture.command('stop', { stop_script:
      `await runCommand('yes x | head -c 1200000', installPath);` });
    await fixture.runner.accept(command);
    await eventually(() => fixture.finished(command.commandId), 'noisy child completion');
    await eventually(() => fixture.reports.some(report => report.path.endsWith('/run-status') &&
      report.body.status === 'stopped' && report.body.pid === null), 'noisy child stopped report delivery');
    const output = fixture.logs.filter(entry => entry.message.includes('stdout: '));
    expect(output.length).toBeGreaterThan(1);
    expect(output.every(entry => entry.message.split('stdout: ')[1]!.length <= 4000)).toBe(true);
    expect(output.reduce((total, entry) => total + entry.message.split('stdout: ')[1]!.length, 0))
      .toBeLessThanOrEqual(1024 * 1024);
    expect(fixture.logs.filter(entry => entry.message.includes('output limit reached'))).toHaveLength(1);
    expect(fixture.reports.at(-1)?.body).toEqual({ status: 'stopped', pid: null, completedCommandId: command.commandId });
  }, 15_000);
});

describe('generated Blockly file helper contract', () => {
  function runtimeFixture() {
    const root = mkdtempSync('/tmp/opencode/agent-blockly-');
    cleanups.push(async () => { rmSync(root, { recursive: true, force: true }); });
    return { root, runtime: createFileRuntime(root, 'http://127.0.0.1:3000') };
  }

  it('supports a generated create/copy/replace/move/remove configuration flow', async () => {
    const { root, runtime } = runtimeFixture();
    await runtime.createFolder(root, 'configs');
    await runtime.createFile(join(root, 'configs'), 'server.cfg', ['port=27015', 'name=LAN']);
    await runtime.copyFile(join(root, 'configs'), 'server.cfg', root, 'backup.cfg');
    await runtime.findReplaceInFile(join(root, 'configs'), 'server.cfg', 'LAN', 'Tournament');
    await runtime.moveFile(join(root, 'configs'), 'server.cfg', root, 'active.cfg');
    expect(await Bun.file(join(root, 'active.cfg')).text()).toBe('port=27015\nname=Tournament');
    expect(await Bun.file(join(root, 'backup.cfg')).text()).toBe('port=27015\nname=LAN');
    expect(await Bun.file(join(root, 'configs', 'server.cfg')).exists()).toBe(false);
    await runtime.removeFile(root, 'backup.cfg');
    expect(await Bun.file(join(root, 'backup.cfg')).exists()).toBe(false);
  });

  it('writes the exact little-endian hex bytes produced by generated encoding blocks', async () => {
    const { root, runtime } = runtimeFixture();
    await runtime.createHexFile(root, 'binary.cfg', 6, [
      { address: '0', data: runtime.toUtf16LE('AB') },
      { address: '4', data: runtime.toANSI('!?') },
    ]);
    expect([...new Uint8Array(await Bun.file(join(root, 'binary.cfg')).arrayBuffer())])
      .toEqual([65, 0, 66, 0, 33, 63]);
    await expect(runtime.createHexFile(root, 'bad.cfg', 1, [{ address: '1', data: 'ff' }]))
      .rejects.toThrow();
    expect(await Bun.file(join(root, 'bad.cfg')).exists()).toBe(false);
  });

  it('rejects traversal, symbolic links, and deletion of the install root', async () => {
    const { root, runtime } = runtimeFixture();
    const outside = mkdtempSync('/tmp/opencode/agent-outside-');
    cleanups.push(async () => { rmSync(outside, { recursive: true, force: true }); });
    symlinkSync(outside, join(root, 'linked'));
    await expect(runtime.createFile(outside, 'escape.txt', ['unsafe'])).rejects.toThrow();
    await expect(runtime.createFile(root, '../escape.txt', ['unsafe'])).rejects.toThrow();
    await expect(runtime.createFile(join(root, 'linked'), 'escape.txt', ['unsafe'])).rejects.toThrow();
    await expect(runtime.removeFolder(root, '')).rejects.toThrow();
    expect(await Bun.file(join(outside, 'escape.txt')).exists()).toBe(false);
  });
});

describe('lifecycle wire command validation', () => {
  function command() {
    const now = Date.now();
    return { version: 1 as const, commandId: crypto.randomUUID(), agentId: 7, serverId: 42,
      operation: 'start' as const, issuedAt: now, expiresAt: now + 30_000,
      input: { game_server_id: 42, play_script: 'await run(executable, "");' } };
  }

  it('accepts a bounded command using the existing lifecycle payload field names', () => {
    const input = command();
    expect(lifecycleCommandSchema.parse(input)).toEqual(input);
  });

  it('rejects mismatched targets, unbounded lifetimes, and arbitrary input fields', () => {
    const input = command();
    for (const invalid of [
      { ...input, input: { ...input.input, game_server_id: 43 } },
      { ...input, expiresAt: input.issuedAt },
      { ...input, expiresAt: input.issuedAt + 60_001 },
      { ...input, input: { ...input.input, arbitraryExecutable: '/bin/sh' } },
      { ...input, input: { ...input.input, play_script: 'x'.repeat(128 * 1024 + 1) } },
      { ...input, input: { ...input.input, query_port: 65536 } },
    ]) expect(lifecycleCommandSchema.safeParse(invalid).success).toBe(false);
  });
});
