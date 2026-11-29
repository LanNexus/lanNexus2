import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { JobRunner, MAX_MANAGED_SERVERS, MAX_COMMAND_HISTORY } from '../src/core/job-runner';
import type { AgentConfig } from '../src/config';
import type { AgentLogger } from '../src/logger';
import type { ServerClient } from '../src/api/server-client';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const logger = { info() {}, warn() {}, error() {}, debug() {} } as unknown as AgentLogger;
async function until(predicate: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 4000;
  while (!await predicate()) { if (Date.now() > deadline) throw new Error('Condition timed out'); await Bun.sleep(10); }
}
function command(operation: 'start' | 'stop' | 'install' | 'uninstall', input: Record<string, unknown> = {}, serverId = 1) {
  const now = Date.now();
  return { version: 1 as const, commandId: crypto.randomUUID(), agentId: 7, serverId, operation,
    issuedAt: now, expiresAt: now + 60_000, input: { game_server_id: serverId, ...input } };
}
async function fixture(server = 'http://127.0.0.1:3000') {
  const root = await mkdtemp('/tmp/opencode/lifecycle-regression-');
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const delivered: Array<Record<string, unknown>> = [];
  const client = { agentId: 7 as number | null, token: 'secret' as string | null,
    async reportRunStatus(_id: number, payload: Record<string, unknown>) { delivered.push(payload); },
    async reportInstallStatus(_id: number, payload: Record<string, unknown>) { delivered.push(payload); } };
  const config = { dataDir: root, server, ip: '127.0.0.1', allowInsecureExecution: true } as AgentConfig;
  let runner = new JobRunner(config, logger, client as unknown as ServerClient);
  cleanup.push(async () => runner.close());
  const journal = new Database(join(root, 'authenticated-lifecycle.sqlite'));
  cleanup.push(async () => journal.close());
  const namespace = new Bun.CryptoHasher('sha256').update(server).digest('hex');
  for (let id = 1; id <= MAX_MANAGED_SERVERS + 1; id++) {
    await mkdir(join(root, 'instances', namespace, '7', String(id)), { recursive: true });
    journal.query('INSERT INTO installed VALUES (?,?,?)').run(namespace, 7, id);
  }
  return { root, client, delivered, journal, config, get runner() { return runner; },
    instance: join(root, 'instances', namespace, '7', '1'),
    status(id: string) { return journal.query<{status: string}, [string]>('SELECT status FROM commands WHERE id=?').get(id)?.status; },
    async restart() { await runner.close(); runner = new JobRunner(config, logger, client as unknown as ServerClient); },
  };
}

test('accepted queued work executes after its admission expiry', async () => {
  const f = await fixture();
  const start = command('start', { play_script: 'await runCommand("sleep 0.2", installPath); await runCommand("sleep 30", installPath, {detached:true});' });
  const stop = command('stop', { stop_script: 'await createFile(installPath,"queued-ran",["yes"]);' });
  stop.expiresAt = stop.issuedAt + 50;
  expect((await f.runner.accept(start)).accepted).toBe(true);
  expect((await f.runner.accept(stop)).accepted).toBe(true);
  await until(() => f.status(stop.commandId) === 'completed');
  expect(Date.now()).toBeGreaterThan(stop.expiresAt);
  expect(await Bun.file(join(f.instance, 'queued-ran')).text()).toBe('yes');
});

test('throwing after launch and immediate process failure never report running', async () => {
  const f = await fixture();
  for (const script of [
    'await runCommand("sleep 30", installPath, {detached:true}); throw new Error("after launch");',
    'await runCommand("exit 7", installPath, {detached:true});',
  ]) {
    const start = command('start', { play_script: script });
    expect((await f.runner.accept(start)).accepted).toBe(true);
    await until(() => f.status(start.commandId) === 'failed');
  }
  expect(f.delivered.some(row => row.status === 'running')).toBe(false);
});

test('preparatory runCommand waits before run starts the owned executable', async () => {
  const f = await fixture();
  const start = command('start', { play_script: 'await createFile(installPath,"server.sh",["#!/bin/sh","sleep 30"]); await runCommand("chmod +x server.sh",installPath); await run("server.sh",{});' });
  expect((await f.runner.accept(start)).accepted).toBe(true);
  await until(() => f.delivered.some(row => row.status === 'running'));
  expect(f.status(start.commandId)).toBe('completed');
});

test('terminal install reports survive outage and offline restart without executing again', async () => {
  const zip = Buffer.alloc(22); zip.writeUInt32LE(0x06054b50);
  let downloads = 0;
  const controller = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch() { downloads++; return new Response(zip); } });
  cleanup.push(async () => { controller.stop(true); });
  const f = await fixture(`http://127.0.0.1:${controller.port}`);
  let online = false;
  f.client.reportInstallStatus = async (_id, payload) => { if (!online) throw new Error('offline'); f.delivered.push(payload); };
  const install = command('install', { archive: `${f.config.server}/uploads/servers/archives/empty.zip`, archive_checksum: new Bun.CryptoHasher('sha256').update(zip).digest('hex') });
  expect((await f.runner.accept(install)).accepted).toBe(true);
  for (const operation of ['start', 'stop'] as const) {
    expect(await f.runner.accept(command(operation))).toEqual({ accepted: false, code: 'BUSY' });
  }
  await until(() => f.status(install.commandId) === 'completed');
  expect(f.journal.query<{count: number}, []>('SELECT count(*) AS count FROM status_outbox').get()?.count).toBe(1);
  f.client.agentId = null; f.client.token = null;
  await f.restart();
  online = true; f.client.agentId = 7; f.client.token = 'replacement-token';
  await until(() => f.delivered.some(row => row.isInstalled === true));
  expect(downloads).toBe(1);
  expect(f.status(install.commandId)).toBe('completed');
});

test('a delayed old stopped report cannot overwrite a newer running report', async () => {
  const f = await fixture();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let blocked = false;
  f.client.reportRunStatus = async (_id, payload) => {
    if (payload.status === 'stopped' && !blocked) { blocked = true; await gate; }
    f.delivered.push(payload);
  };
  const first = command('start', { play_script: 'await runCommand("sleep 0.3",installPath,{detached:true});' });
  expect((await f.runner.accept(first)).accepted).toBe(true);
  await until(() => blocked);
  const second = command('start', { play_script: 'await runCommand("sleep 30",installPath,{detached:true});' });
  expect((await f.runner.accept(second)).accepted).toBe(true);
  try {
    await until(() => f.status(second.commandId) === 'completed');
    expect(f.delivered.filter(row => row.status === 'running')).toHaveLength(1);
    release();
    await until(() => f.delivered.filter(row => row.status === 'running').length === 2);
    expect(f.delivered.map(row => row.status)).toEqual(['running', 'stopped', 'running']);
  } finally { release(); }
});

test('terminal commands compact scripts but retain replay-window dedup and pending reports', async () => {
  const f = await fixture();
  f.client.reportInstallStatus = async () => { throw new Error('offline'); };
  const first = command('install', { install_script: `throw new Error(${JSON.stringify('private-script-marker'.repeat(1000))});` });
  expect((await f.runner.accept(first)).accepted).toBe(true);
  await until(() => f.status(first.commandId) === 'failed');
  const retained = f.journal.query<{command: string; digest: string}, [string]>('SELECT command,digest FROM commands WHERE id=?').get(first.commandId)!;
  expect(retained.command).not.toContain('private-script-marker');
  expect(retained.command.length).toBeLessThan(400);
  expect(retained.digest).toHaveLength(64);
  expect((await f.runner.accept(first)).code).toBe('DUPLICATE');
  expect((await f.runner.accept({ ...first, input: { ...first.input, install_script: 'different' } })).code).toBe('COMMAND_CONFLICT');
  // Keep this tombstone through the validity+skew window, even after newer work.
  const second = command('uninstall');
  await f.runner.accept(second);
  await until(() => f.status(second.commandId) === 'completed');
  expect(f.status(first.commandId)).toBe('failed');
  f.journal.query("UPDATE commands SET command=json_set(command,'$.expiresAt',?) WHERE id=?").run(Date.now() - 30_001, first.commandId);
  await f.runner.accept(command('uninstall'));
  expect(f.status(first.commandId)).toBeUndefined();
  expect(f.journal.query<{count: number}, []>("SELECT count(*) AS count FROM status_outbox WHERE kind='install'").get()?.count).toBe(2);
});

test('managed capacity reserves queued starts and stopping releases a slot', async () => {
  const f = await fixture();
  const starts: ReturnType<typeof command>[] = [];
  for (let id = 1; id <= MAX_MANAGED_SERVERS; id++) {
    const start = command('start', { play_script: 'await runCommand("sleep 30",installPath,{detached:true});' }, id);
    starts.push(start);
    expect((await f.runner.accept(start)).accepted).toBe(true);
  }
  const extra = command('start', { play_script: 'await runCommand("sleep 30",installPath,{detached:true});' }, MAX_MANAGED_SERVERS + 1);
  expect((await f.runner.accept(extra)).code).toBe('CAPACITY');
  await until(() => starts.every(start => f.status(start.commandId) === 'completed'));
  expect((await f.runner.accept(extra)).code).toBe('CAPACITY');
  const stop = command('stop');
  expect((await f.runner.accept(stop)).accepted).toBe(true);
  await until(() => f.status(stop.commandId) === 'completed');
  expect((await f.runner.accept(extra)).accepted).toBe(true);
  await until(() => f.status(extra.commandId) === 'completed');
});

test('journal record ceiling rejects admission without evicting retained reports', async () => {
  const f = await fixture();
  f.client.reportInstallStatus = async () => { throw new Error('offline'); };
  const failed = command('install');
  await f.runner.accept(failed);
  await until(() => f.status(failed.commandId) === 'failed');
  const controller = new Bun.CryptoHasher('sha256').update(f.config.server).digest('hex');
  f.journal.transaction(() => {
    for (let i = 1; i < MAX_COMMAND_HISTORY; i++) {
      const retained = command('stop', {}, i + 1000);
      f.journal.query('INSERT INTO commands(controller,id,agent,server,command,status,digest) VALUES(?,?,?,?,?,?,?)')
        .run(controller, retained.commandId, 7, retained.serverId, JSON.stringify(retained), 'completed', 'tombstone');
    }
  })();
  expect((await f.runner.accept(command('stop', {}, 2))).code).toBe('JOURNAL_CAPACITY');
  expect(f.journal.query<{count: number}, []>('SELECT count(*) AS count FROM commands').get()?.count).toBe(MAX_COMMAND_HISTORY);
  expect(f.journal.query<{count: number}, []>("SELECT count(*) AS count FROM status_outbox WHERE kind='install'").get()?.count).toBe(1);
});

test('failed durable insertion is rejected before any script is queued', async () => {
  const f = await fixture();
  f.journal.exec("CREATE TRIGGER deny_command BEFORE INSERT ON commands BEGIN SELECT RAISE(FAIL,'storage unavailable'); END;");
  const start = command('start', { play_script: 'await createFile(installPath,"must-not-run",["unsafe"]);' });
  expect(await f.runner.accept(start)).toEqual({ accepted: false, code: 'STORAGE_UNAVAILABLE' });
  expect(f.status(start.commandId)).toBeUndefined();
  await Bun.sleep(30);
  expect(await Bun.file(join(f.instance, 'must-not-run')).exists()).toBe(false);
});

test('deleted and reassigned servers retire terminal reports without poisoning unrelated work', async () => {
  const f = await fixture();
  for (const code of [404, 403]) {
    f.client.reportInstallStatus = async () => { throw new Error(`Report failed (HTTP ${code})`); };
    const install = command('install', {}, code);
    await f.runner.accept(install);
    await until(() => Boolean(f.journal.query('SELECT 1 FROM retired_reports WHERE reason=?').get(`HTTP_${code}`)));
  }
  expect(f.journal.query<{count: number}, []>('SELECT count(*) AS count FROM status_outbox').get()?.count).toBe(0);
  const start = command('start', { play_script: 'await runCommand("sleep 30",installPath,{detached:true});' });
  expect((await f.runner.accept(start)).accepted).toBe(true);
  await until(() => f.status(start.commandId) === 'completed');
  const stop = command('stop');
  expect((await f.runner.accept(stop)).accepted).toBe(true);
  await until(() => f.status(stop.commandId) === 'completed');
});

test('401 remains retryable through token refresh', async () => {
  const f = await fixture();
  let refreshed = false;
  f.client.reportInstallStatus = async (_id, payload) => {
    if (!refreshed) throw new Error('Report failed (HTTP 401)');
    f.delivered.push(payload);
  };
  await f.runner.accept(command('install'));
  await until(() => Boolean(f.journal.query('SELECT 1 FROM status_outbox WHERE attempts>0').get()));
  expect(f.journal.query<{count: number}, []>('SELECT count(*) AS count FROM retired_reports').get()?.count).toBe(0);
  refreshed = true; f.client.token = 'refreshed';
  await until(() => f.delivered.some(report => report.installStatus === 'failed'));
});

test('replacement identities retire old backlog with bounded dead letters', async () => {
  const f = await fixture();
  const controller = new Bun.CryptoHasher('sha256').update(f.config.server).digest('hex');
  f.journal.transaction(() => {
    for (let i = 0; i < 4100; i++) f.journal.query('INSERT INTO status_outbox(controller,agent,server,kind,payload) VALUES(?,?,?,?,?)')
      .run(controller, 6, i, 'run', '{"status":"stopped"}');
  })();
  const start = command('start', { play_script: 'await runCommand("sleep 30",installPath,{detached:true});' });
  expect((await f.runner.accept(start)).accepted).toBe(true);
  expect(f.journal.query<{count: number}, []>('SELECT count(*) AS count FROM status_outbox WHERE agent=6').get()?.count).toBe(0);
  expect(f.journal.query<{count: number}, []>('SELECT count(*) AS count FROM retired_reports').get()?.count).toBe(256);
  await until(() => f.status(start.commandId) === 'completed');
});

test('stop and uninstall retain reserved capacity despite unrelated report backlog', async () => {
  const f = await fixture();
  const controller = new Bun.CryptoHasher('sha256').update(f.config.server).digest('hex');
  f.journal.transaction(() => {
    for (let i = 0; i < 4096; i++) f.journal.query('INSERT INTO status_outbox(controller,agent,server,kind,payload,next_attempt) VALUES(?,?,?,?,?,?)')
      .run(controller, 7, i + 1000, 'install', '{"isInstalled":false}', Date.now() + 60_000);
  })();
  expect((await f.runner.accept(command('start'))).code).toBe('JOURNAL_CAPACITY');
  const stop = command('stop');
  expect((await f.runner.accept(stop)).accepted).toBe(true);
  await until(() => f.status(stop.commandId) === 'completed');
  const uninstall = { ...command('stop', {}, 2), operation: 'uninstall' };
  expect((await f.runner.accept(uninstall)).accepted).toBe(true);
  await until(() => f.status(uninstall.commandId) === 'completed');
});

for (const failing of [false, true]) test(`termination confirmation retains ownership and capacity during ${failing ? 'failed' : 'normal'} stop`, async () => {
  const f = await fixture();
  const starts = Array.from({length: MAX_MANAGED_SERVERS}, (_, i) => command('start', { play_script: 'await runCommand("sleep 30",installPath,{detached:true});' }, i + 1));
  for (const start of starts) await f.runner.accept(start);
  await until(() => starts.every(start => f.status(start.commandId) === 'completed'));
  const internals = f.runner as unknown as { managed: Map<number, ChildProcess>; kill(worker: ChildProcess): void };
  const owned = internals.managed.get(1)!;
  const kill = internals.kill.bind(f.runner);
  let requested = false;
  internals.kill = worker => { if (worker === owned) requested = true; else kill(worker); };
  const stop = command('stop', failing ? {stop_script: 'throw new Error("stop failed");'} : {});
  try {
    expect((await f.runner.accept(stop)).accepted).toBe(true);
    await until(() => requested);
    expect(f.delivered.some(report => report.status === 'stopped')).toBe(false);
    expect(f.status(stop.commandId)).toBe('running');
    expect((await f.runner.accept(command('start'))).code).toBe('ALREADY_RUNNING');
    const replacement = command('start', { play_script: 'await runCommand("sleep 30",installPath,{detached:true});' }, MAX_MANAGED_SERVERS + 1);
    expect((await f.runner.accept(replacement)).code).toBe('CAPACITY');
    internals.kill = kill; kill(owned);
    await until(() => f.status(stop.commandId) === (failing ? 'failed' : 'completed'));
    await until(() => !internals.managed.has(1));
    expect((await f.runner.accept(replacement)).accepted).toBe(true);
    await until(() => f.status(replacement.commandId) === 'completed');
  } finally { internals.kill = kill; kill(owned); }
});
