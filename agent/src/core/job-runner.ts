import { Database } from 'bun:sqlite';
import { mkdirSync, chmodSync, lstatSync } from 'node:fs';
import { mkdir, rm, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { AgentConfig } from '../config';
import type { AgentLogger } from '../logger';
import type { ServerClient } from '../api/server-client';
import { executionCommandSchema, commandExpired, type ExecutionCommand, type CommandAcceptance } from './lifecycle-commands';
import { MAX_COMMAND_BYTES } from '../api/lifecycle-protocol';
import { backendReady, isStandalone, lifecycleWorkerFlag, protectDataDirectory, terminateWindowsProcessTree, workerEnvironment } from './platform';

export const MAX_MANAGED_SERVERS = 8;
export const MAX_COMMAND_HISTORY = 1024;
const MAX_PENDING_REPORTS = 4096;
const MAX_DATABASE_BYTES = 64 * 1024 * 1024;
const CLEANUP_RESERVE = 32;
interface Row { id: string; agent: number; server: number; command: string; status: string; digest: string }
interface ReportRow { sequence: number; agent: number; server: number; kind: 'install' | 'run'; payload: string; attempts: number; next_attempt: number }

/** Authenticated work has a separate durable journal; legacy jobs.jsonl is never read. */
export class JobRunner {
  private readonly db: Database;
  private readonly pending: ExecutionCommand[] = [];
  private readonly busy = new Set<number>();
  private readonly managed = new Map<number, ChildProcess>();
  private readonly startReservations = new Set<number>();
  private readonly workers = new Set<ChildProcess>();
  private readonly umuWorkers = new WeakSet<ChildProcess>();
  private readonly reports = new Set<Promise<void>>();
  private readonly reporting = new Set<number>();
  private readonly terminations = new Map<ChildProcess, Promise<boolean>>();
  private readonly exitCleanups = new Set<Promise<void>>();
  private readonly reportTimer: ReturnType<typeof setInterval>;
  private closed = false;
  private active = 0;
  private readonly namespace: string;

  constructor(private readonly config: AgentConfig, private readonly logger: AgentLogger, private readonly client: ServerClient) {
    protectDataDirectory(config.dataDir);
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    this.namespace = new Bun.CryptoHasher('sha256').update(config.server).digest('hex');
    this.db = new Database(join(config.dataDir, 'authenticated-lifecycle.sqlite'));
    chmodSync(join(config.dataDir, 'authenticated-lifecycle.sqlite'), 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      PRAGMA wal_autocheckpoint=64; PRAGMA journal_size_limit=1048576;
      CREATE TABLE IF NOT EXISTS commands (controller TEXT NOT NULL, id TEXT NOT NULL, agent INTEGER NOT NULL,
        server INTEGER NOT NULL, command TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY(controller,id));
      CREATE TABLE IF NOT EXISTS installed (controller TEXT NOT NULL, agent INTEGER NOT NULL, server INTEGER NOT NULL,
        PRIMARY KEY(controller,agent,server));
      CREATE TABLE IF NOT EXISTS status_outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        controller TEXT NOT NULL, agent INTEGER NOT NULL, server INTEGER NOT NULL, kind TEXT NOT NULL,
        payload TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS retired_reports (sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        agent INTEGER NOT NULL, server INTEGER NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL, retired_at INTEGER NOT NULL);`);
    const columns = this.db.query<{name: string}, []>('PRAGMA table_info(commands)').all();
    if (!columns.some(column => column.name === 'digest')) this.db.exec('ALTER TABLE commands ADD COLUMN digest TEXT');
    // Migrate one row at a time, never an unbounded JS array of old scripts.
    for (const row of this.db.query<{rowid: number; command: string}, []>('SELECT rowid,command FROM commands WHERE digest IS NULL').iterate()) {
      this.db.query('UPDATE commands SET digest=? WHERE rowid=?')
        .run(new Bun.CryptoHasher('sha256').update(row.command).digest('hex'), row.rowid);
    }
    // Never replay an ambiguous command. Queued work also fails closed: a newly
    // authenticated command is required after a restart.
    this.db.query("UPDATE commands SET status='interrupted' WHERE status IN ('queued','running')").run();
    this.maintainHistory();
    this.prepareRecovery();
    const pageSize = this.db.query<{page_size: number}, []>('PRAGMA page_size').get()!.page_size;
    if (this.db.query<{page_count: number}, []>('PRAGMA page_count').get()!.page_count * pageSize > MAX_DATABASE_BYTES) {
      try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;'); }
      catch (error) { this.logger.warn('Journal compaction deferred; retained reports are preserved', error); }
    }
    this.db.exec(`PRAGMA max_page_count=${Math.floor(MAX_DATABASE_BYTES / pageSize)}`);
    this.reportTimer = setInterval(() => this.flushReports(), 250);
    this.reportTimer.unref();
  }

  async accept(value: unknown): Promise<CommandAcceptance> {
    if (!backendReady()) return { accepted: false, code: 'BACKEND_UNAVAILABLE' };
    if (this.closed) return { accepted: false, code: 'SHUTTING_DOWN' };
    if (new URL(this.config.server).protocol !== 'https:' && !this.config.allowInsecureExecution) return { accepted: false, code: 'INSECURE_TRANSPORT' };
    const parsed = executionCommandSchema.safeParse(value);
    if (!parsed.success) return { accepted: false, code: 'INVALID_COMMAND' };
    const command = parsed.data;
    if (command.agentId !== this.client.agentId || !this.client.token) return { accepted: false, code: 'WRONG_AGENT' };
    if (commandExpired(command)) return { accepted: false, code: 'EXPIRED' };
    const serialized = JSON.stringify(command);
    if (Buffer.byteLength(serialized) > MAX_COMMAND_BYTES) return { accepted: false, code: 'COMMAND_TOO_LARGE' };
    const digest = new Bun.CryptoHasher('sha256').update(serialized).digest('hex');
    const existing = this.db.query<Row, [string, string]>('SELECT * FROM commands WHERE controller=? AND id=?').get(this.namespace, command.commandId);
    if (existing) {
      if (existing.digest !== digest) return { accepted: false, code: 'COMMAND_CONFLICT' };
      return { accepted: true, code: existing.status === 'interrupted' ? 'INTERRUPTED' : 'DUPLICATE' };
    }
    if (command.operation !== 'stop' && this.managed.has(command.serverId)) return { accepted: false, code: 'ALREADY_RUNNING' };
    if (command.operation === 'start') {
      if (this.startReservations.has(command.serverId)) return { accepted: false, code: 'ALREADY_STARTING' };
      if (this.startReservations.size >= MAX_MANAGED_SERVERS) return { accepted: false, code: 'CAPACITY' };
    }
    const cleanup = command.operation === 'stop' || command.operation === 'uninstall';
    if (this.pending.length + this.active >= (cleanup ? 64 + CLEANUP_RESERVE : 64)) return { accepted: false, code: 'QUEUE_FULL' };
    try {
      const changesInstallation = command.operation === 'install' || command.operation === 'uninstall';
      const inFlight = this.db.query<{ operation: string }, [string, number, number]>(`SELECT json_extract(command,'$.operation') AS operation
        FROM commands WHERE controller=? AND agent=? AND server=? AND status IN ('queued','running')`)
        .all(this.namespace, command.agentId, command.serverId);
      if (inFlight.some(({ operation }) => changesInstallation || operation !== 'start' || command.operation !== 'stop')) {
        return { accepted: false, code: 'BUSY' };
      }
      // A stop must still be able to clean up a worker we own if its files vanished.
      if (!changesInstallation && !(command.operation === 'stop' && this.managed.has(command.serverId))) {
        const installed = this.db.query('SELECT 1 FROM installed WHERE controller=? AND agent=? AND server=?')
          .get(this.namespace, command.agentId, command.serverId);
        if (!installed || !lstatSync(this.installRoot(command), { throwIfNoEntry: false })?.isDirectory()) {
          return { accepted: false, code: 'NOT_INSTALLED' };
        }
      }
      this.retireOldIdentities();
      this.maintainHistory();
      const history = this.db.query<{count: number}, []>('SELECT count(*) AS count FROM commands').get()!.count;
      const outbox = this.db.query<{count: number}, [string, number]>('SELECT count(*) AS count FROM status_outbox WHERE controller=? AND agent=?')
        .get(this.namespace, command.agentId)!.count;
      const pages = this.db.query<{page_count: number}, []>('PRAGMA page_count').get()!.page_count;
      const free = this.db.query<{freelist_count: number}, []>('PRAGMA freelist_count').get()!.freelist_count;
      const pageSize = this.db.query<{page_size: number}, []>('PRAGMA page_size').get()!.page_size;
      const replaceable = this.db.query<{id: string}, [string, number, number, number]>(`SELECT id FROM commands
        WHERE controller=? AND agent=? AND server=? AND status NOT IN ('queued','running')
        AND json_extract(command,'$.expiresAt') < ? LIMIT 1`).get(this.namespace, command.agentId, command.serverId, Date.now() - 30_000);
      if (history - (replaceable ? 1 : 0) >= (cleanup ? MAX_COMMAND_HISTORY : MAX_COMMAND_HISTORY - CLEANUP_RESERVE) ||
          outbox + (this.pending.length + this.active) * 3 + this.managed.size >= MAX_PENDING_REPORTS + (cleanup ? CLEANUP_RESERVE * 3 : 0) ||
          pages * pageSize > MAX_DATABASE_BYTES ||
          (pages - free) * pageSize + Buffer.byteLength(serialized) > MAX_DATABASE_BYTES - (cleanup ? 8 : 16) * 1024 * 1024) {
        return { accepted: false, code: 'JOURNAL_CAPACITY' };
      }
      this.db.transaction(() => {
        if (replaceable) this.db.query('DELETE FROM commands WHERE controller=? AND id=?').run(this.namespace, replaceable.id);
        this.db.query('INSERT INTO commands(controller,id,agent,server,command,status,digest) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(this.namespace, command.commandId, command.agentId, command.serverId, serialized, 'queued', digest);
        if (changesInstallation) this.clearInstalled(command);
      })();
    } catch (error) {
      this.logger.error('Lifecycle admission persistence failed; command not accepted', error);
      return { accepted: false, code: 'STORAGE_UNAVAILABLE' };
    }
    if (command.operation === 'start') this.startReservations.add(command.serverId);
    this.pending.push(command);
    // Durable insertion above must complete before the transport acknowledges.
    queueMicrotask(() => this.pump());
    return { accepted: true };
  }

  private maintainHistory(): void {
    // Preserve compact latest-per-server recovery records. Dedup tombstones for
    // other commands survive their entire validity window plus 30s clock skew.
    this.db.exec(`UPDATE commands SET command=json_set(command,'$.input',json_object('game_server_id',server))
      WHERE status NOT IN ('queued','running') AND json_valid(command);`);
    this.db.query(`DELETE FROM commands WHERE status NOT IN ('queued','running')
      AND json_extract(command,'$.expiresAt') < ? AND rowid NOT IN
      (SELECT max(rowid) FROM commands GROUP BY controller,agent,server)`).run(Date.now() - 30_000);
    this.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  }

  /** Prepare reconciliation durably, even when startup registration is offline. */
  private prepareRecovery(): void {
    const rows = this.db.query<Row, [string]>(`SELECT * FROM commands WHERE rowid IN
      (SELECT max(rowid) FROM commands WHERE controller=? GROUP BY agent,server) ORDER BY rowid DESC`);
    this.db.transaction(() => {
      // A previous worker cannot survive its ownership IPC channel. Downgrade
      // retained run reports in place, preserving their FIFO position relative
      // to install reports and their one-shot controller side effects.
      this.db.query("UPDATE status_outbox SET payload=? WHERE controller=? AND kind='run'")
        .run(JSON.stringify({ status: 'stopped', pid: null }), this.namespace);
      for (const row of rows.iterate(this.namespace)) {
        const parsed = executionCommandSchema.safeParse(JSON.parse(row.command));
        if (!parsed.success) continue;
        const command = parsed.data;
        if (row.status === 'interrupted') {
          this.logger.warn(`[server=${row.server} job=${row.id}] interrupted by agent restart; script will not be replayed`);
          if (command.operation === 'install' || command.operation === 'uninstall') {
            this.clearInstalled(command);
            this.enqueueReport(command, 'install', { isInstalled: false, installStatus: 'failed' });
          } else this.enqueueReport(command, 'run', { status: 'stopped', pid: null });
          this.status(command, 'failed');
        } else if (command.operation === 'start' || command.operation === 'stop') {
          // Worker ownership is tied to the old IPC channel, never to a persisted
          // PID that might now belong to an unrelated process.
          const retained = this.db.query('SELECT 1 FROM status_outbox WHERE controller=? AND agent=? AND server=? AND kind=?')
            .get(this.namespace, command.agentId, command.serverId, 'run');
          if (!retained) this.enqueueReport(command, 'run', { status: 'stopped', pid: null });
        }
      }
    })();
  }

  async recover(): Promise<void> { this.flushReports(); }

  private pump(): void {
    if (this.closed) return;
    while (this.active < 2) {
      const index = this.pending.findIndex(command => !this.busy.has(command.serverId));
      if (index < 0) return;
      const command = this.pending.splice(index, 1)[0]!;
      this.busy.add(command.serverId); this.active++;
      void this.execute(command).catch(error => this.logger.error('Lifecycle execution failed', error)).finally(() => {
        if (command.operation === 'start' && !this.managed.has(command.serverId)) this.startReservations.delete(command.serverId);
        this.busy.delete(command.serverId); this.active--; this.pump();
      });
    }
  }

  private status(command: ExecutionCommand, status: string): void {
    if (status === 'queued' || status === 'running') {
      this.db.query('UPDATE commands SET status=? WHERE controller=? AND id=?').run(status, this.namespace, command.commandId);
    } else {
      const minimal = JSON.stringify({ ...command, input: { game_server_id: command.serverId } });
      this.db.query('UPDATE commands SET status=?,command=? WHERE controller=? AND id=?').run(status, minimal, this.namespace, command.commandId);
    }
  }

  private report(command: ExecutionCommand, kind: 'install' | 'run', payload: Record<string, unknown>): Promise<void> {
    this.enqueueReport(command, kind, payload);
    this.flushReports();
    return Promise.resolve();
  }

  private enqueueReport(command: ExecutionCommand, kind: 'install' | 'run', payload: Record<string, unknown>): void {
    this.db.query('INSERT INTO status_outbox(controller,agent,server,kind,payload) VALUES(?,?,?,?,?)')
      .run(this.namespace, command.agentId, command.serverId, kind, JSON.stringify(payload));
  }

  private flushReports(): void {
    if (this.closed || this.client.agentId === null || !this.client.token) return;
    this.retireOldIdentities();
    // Select only the oldest report per server. Installation transitions are
    // never coalesced: their controller-side autoStart effects must be delivered.
    const heads = this.db.query<ReportRow, [string, number]>(`SELECT * FROM status_outbox
      WHERE sequence IN (SELECT min(sequence) FROM status_outbox WHERE controller=? AND agent=? GROUP BY server)`)
      .all(this.namespace, this.client.agentId);
    for (const row of heads) {
      if (this.reports.size >= 2) break;
      if (this.reporting.has(row.server) || row.next_attempt > Date.now()) continue;
      this.reporting.add(row.server);
      const pending = this.deliverReport(row).finally(() => {
        this.reporting.delete(row.server); this.reports.delete(pending);
        this.flushReports();
      });
      this.reports.add(pending);
    }
  }

  private async deliverReport(row: ReportRow): Promise<void> {
    try {
      const payload = JSON.parse(row.payload) as Record<string, unknown>;
      if (row.kind === 'install') await this.client.reportInstallStatus(row.server, payload);
      else await this.client.reportRunStatus(row.server, payload);
      this.db.query('DELETE FROM status_outbox WHERE sequence=?').run(row.sequence);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const status = (error as {status?: number} | null)?.status ?? Number(/\(HTTP (\d{3})\)/.exec(message)?.[1]);
      if (status === 403 || status === 404 || (status === 400 && message.includes('This server is assigned to another agent'))) {
        this.retireReports('agent=? AND server=?', [row.agent, row.server], `HTTP_${status}`);
        return;
      }
      const attempts = row.attempts + 1;
      const delay = Math.min(30_000, 250 * 2 ** Math.min(attempts - 1, 7));
      this.db.query('UPDATE status_outbox SET attempts=?,next_attempt=? WHERE sequence=?')
        .run(attempts, Date.now() + delay, row.sequence);
      if (attempts === 1 || attempts % 10 === 0) {
        this.logger.warn(`[server=${row.server}] Status retained for retry (attempt ${attempts})`, error);
      }
    }
  }

  private retireReports(where: string, values: number[], reason: string): void {
    this.db.transaction(() => {
      this.db.query(`INSERT INTO retired_reports(agent,server,kind,reason,retired_at)
        SELECT agent,server,kind,?,? FROM status_outbox WHERE controller=? AND ${where}`)
        .run(reason, Date.now(), this.namespace, ...values);
      this.db.query(`DELETE FROM status_outbox WHERE controller=? AND ${where}`).run(this.namespace, ...values);
      this.db.exec('DELETE FROM retired_reports WHERE sequence NOT IN (SELECT sequence FROM retired_reports ORDER BY sequence DESC LIMIT 256)');
    })();
  }

  private retireOldIdentities(): void {
    if (this.client.agentId === null || !this.client.token) return;
    this.retireReports('agent<>?', [this.client.agentId], 'IDENTITY_REPLACED');
    // An old agent identity can never authorize a replay with the new token.
    this.db.query("DELETE FROM commands WHERE controller=? AND agent<>? AND status NOT IN ('queued','running')")
      .run(this.namespace, this.client.agentId);
  }

  private kill(worker: ChildProcess): void {
    if (!worker.pid) return;
    if (process.platform === 'win32') {
      try { terminateWindowsProcessTree(worker.pid); }
      catch (error) { this.logger.error('Windows process-tree termination failed', error); }
      return;
    }
    try { process.kill(-worker.pid, 'SIGKILL'); } catch { try { worker.kill('SIGKILL'); } catch {} }
  }

  private async groupAlive(pid: number): Promise<boolean> {
    try { process.kill(-pid, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
      return true;
    }
    if (process.platform !== 'linux') return true;
    // Linux can retain orphan zombies until PID 1 reaps them. They own no ports
    // or executable resources; require every non-zombie group member to be gone.
    try {
      for (const entry of await readdir('/proc')) {
        if (!/^\d+$/.test(entry)) continue;
        let stat: string;
        try { stat = await Bun.file(`/proc/${entry}/stat`).text(); } catch { continue; }
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        if (Number(fields[2]) === pid && fields[0] !== 'Z' && fields[0] !== 'X') return true;
      }
      return false;
    } catch { return true; }
  }

  private terminate(worker: ChildProcess): Promise<boolean> {
    if (!worker.pid) return Promise.resolve(true);
    const existing = this.terminations.get(worker);
    if (existing) return existing;
    const pending = (async () => {
      if (process.platform === 'win32') {
        if (worker.exitCode !== null || worker.signalCode !== null) return true;
        try { terminateWindowsProcessTree(worker.pid!); }
        catch (error) {
          if (await this.waitForExit(worker, 250)) return true;
          this.logger.error('Windows process-tree termination failed', error);
          return false;
        }
        const deadline = Date.now() + 7000;
        while (Date.now() < deadline) {
          if (worker.exitCode !== null || worker.signalCode !== null) return true;
          await Bun.sleep(20);
        }
        this.logger.error('Process termination unconfirmed; retaining ownership and capacity');
        return false;
      }
      if (this.umuWorkers.has(worker) && worker.exitCode === null && worker.signalCode === null) {
        // Let the worker signal UMU before group cleanup. Proton can be in its
        // own session, outside the group that the agent can kill directly.
        worker.kill('SIGTERM');
        await this.waitForExit(worker, 2500);
      }
      this.kill(worker);
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const exited = worker.exitCode !== null || worker.signalCode !== null;
        if (exited && (!worker.pid || !await this.groupAlive(worker.pid))) return true;
        await Bun.sleep(20);
      }
      this.logger.error('Process termination unconfirmed; retaining ownership and capacity');
      return false;
    })().finally(() => this.terminations.delete(worker));
    this.terminations.set(worker, pending);
    return pending;
  }

  private waitForExit(worker: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (worker.exitCode !== null || worker.signalCode !== null) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        worker.off('exit', exited);
        resolve(false);
      }, timeoutMs);
      const exited = () => {
        clearTimeout(timer);
        resolve(true);
      };
      worker.once('exit', exited);
    });
  }

  private releaseManaged(serverId: number, worker: ChildProcess): void {
    if (this.managed.get(serverId) !== worker) return;
    this.managed.delete(serverId);
    this.startReservations.delete(serverId);
  }

  private finishInstall(command: ExecutionCommand, installed: boolean, status: 'completed' | 'failed'): void {
    this.db.transaction(() => {
      if (installed) this.db.query('INSERT OR IGNORE INTO installed VALUES (?,?,?)').run(this.namespace, command.agentId, command.serverId);
      else this.clearInstalled(command);
      this.status(command, status);
      this.enqueueReport(command, 'install', {
        isInstalled: installed,
        installStatus: status === 'failed' ? 'failed' : 'idle',
        ...(command.operation === 'uninstall'
          ? { [status === 'completed' ? 'completedCommandId' : 'failedCommandId']: command.commandId }
          : {}),
      });
    })();
    this.flushReports();
  }

  private clearInstalled(command: ExecutionCommand): void {
    this.db.query('DELETE FROM installed WHERE controller=? AND agent=? AND server=?').run(this.namespace, command.agentId, command.serverId);
  }

  private installRoot(command: ExecutionCommand): string {
    return resolve(this.config.dataDir, 'instances', this.namespace, String(command.agentId), String(command.serverId));
  }

  private async execute(command: ExecutionCommand): Promise<void> {
    const root = this.installRoot(command);
    const prefix = `[server=${command.serverId} job=${command.commandId} op=${command.operation}]`;
    let worker: ChildProcess | undefined;
    if (command.agentId !== this.client.agentId) {
      this.status(command, 'failed');
      this.logger.warn(`${prefix} identity changed before execution; no work performed`);
      return;
    }
    try {
      if (['install', 'uninstall', 'start'].includes(command.operation) && this.managed.has(command.serverId)) throw new Error('Server already has a managed process; stop it first');
      this.status(command, 'running');
      if (command.operation === 'install' || command.operation === 'uninstall') {
        await mkdir(root, { recursive: true, mode: 0o700 });
      }
      const env = workerEnvironment(root);
      const workerArgs = isStandalone ? [lifecycleWorkerFlag] : ['--no-env-file', resolve(import.meta.dir, 'script-worker.ts')];
      worker = spawn(process.execPath, workerArgs, {
        cwd: root, detached: process.platform !== 'win32', env,
        stdio: ['pipe', 'pipe', 'pipe', 'ipc'], windowsHide: true,
      });
      this.workers.add(worker);
      const current = worker;
      let logBytes = 0;
      let logLimitReported = false;
      for (const [streamName, stream] of [['stdout', worker.stdout], ['stderr', worker.stderr]] as const) {
        stream?.on('data', (chunk: Buffer) => {
          // Keep draining after the cap so a noisy child cannot block execution.
          if (logBytes >= 1024 * 1024) {
            if (!logLimitReported) { logLimitReported = true; this.logger.warn(`${prefix} output limit reached; further output is drained but omitted`); }
            return;
          }
          const text = chunk.subarray(0, Math.min(chunk.length, 1024 * 1024 - logBytes)).toString('utf8'); logBytes += chunk.length;
          for (let at = 0; at < text.length; at += 4000) this.logger.info(`${prefix} ${streamName}: ${text.slice(at, at + 4000)}`);
        });
      }
      await new Promise<void>((resolveJob, reject) => {
        let settled = false;
        const timeoutMinutes = command.operation === 'install' ? 60 : 10;
        const timer = setTimeout(() => finish(new Error(`Lifecycle script timed out after ${timeoutMinutes} minutes`)), timeoutMinutes * 60_000);
        const finish = (error?: Error) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolveJob(); };
        current.on('error', error => finish(error));
        current.on('exit', (code) => {
          this.workers.delete(current);
          const cleanup = this.terminate(current).then(async confirmed => {
            if (confirmed && this.managed.get(command.serverId) === current) {
              this.releaseManaged(command.serverId, current);
              await this.report(command, 'run', { status: 'stopped', pid: null });
            }
          }).catch(error => this.logger.error('Process exit reconciliation failed', error))
            .finally(() => this.exitCleanups.delete(cleanup));
          this.exitCleanups.add(cleanup);
          finish(new Error(`Worker exited before completing (code ${code})`));
        });
        current.on('message', (message: unknown) => {
          if (!message || typeof message !== 'object') return;
          const event = message as {type?: string; pid?: number; message?: string};
          if (event.type === 'complete') {
            if (command.operation === 'start') {
              if (!event.pid || current.exitCode !== null || current.signalCode !== null) { finish(new Error('Managed process already exited')); return; }
              this.managed.set(command.serverId, current);
              void this.report(command, 'run', { status: 'running', pid: event.pid });
            }
            finish();
          }
          else if (event.type === 'failed') finish(new Error(event.message ?? 'Worker script failed'));
          else if (event.type === 'umu-launching') this.umuWorkers.add(current);
        });
        const input = JSON.stringify({
          command, root, controller: this.config.server, ip: this.config.ip,
          steamcmdPath: this.config.steamcmdPath,
          userProfile: process.platform === 'win32' ? process.env.USERPROFILE : undefined,
          umuDirectory: process.platform === 'linux' ? resolve(this.config.dataDir, 'umu') : undefined,
          accountHome: process.platform === 'linux' ? homedir() : undefined,
          umuDisplayEnvironment: process.platform === 'linux' && command.operation === 'start' && this.config.umuDesktopDisplay
            ? {
              DISPLAY: process.env.DISPLAY,
              XAUTHORITY: process.env.XAUTHORITY,
              WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY,
              XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
            }
            : undefined,
        });
        if (Buffer.byteLength(input) >= 524288) { finish(new Error('Worker input exceeds 512 KiB')); return; }
        current.stdin!.end(input);
      });
      if (process.platform === 'win32' && command.operation !== 'start' &&
          !await this.waitForExit(current, 1000) && !await this.terminate(current)) {
        throw new Error('Worker job cleanup unconfirmed');
      }
      if (command.operation === 'install') {
        this.finishInstall(command, true, 'completed');
      } else if (command.operation === 'uninstall') {
        await rm(root, { recursive: true, force: true });
        this.finishInstall(command, false, 'completed');
      } else if (command.operation === 'stop') {
        const managed = this.managed.get(command.serverId);
        if (managed) {
          if (!await this.terminate(managed)) throw new Error('Server process termination not confirmed');
          this.releaseManaged(command.serverId, managed);
        }
        this.db.transaction(() => {
          this.status(command, 'completed');
          this.enqueueReport(command, 'run', { status: 'stopped', pid: null, completedCommandId: command.commandId });
        })();
        this.flushReports();
      }
      if (command.operation === 'start') this.status(command, 'completed');
      this.logger.info(`${prefix} completed`);
    } catch (error) {
      if (worker) {
        const confirmed = await this.terminate(worker);
        if (confirmed) this.releaseManaged(command.serverId, worker);
        else if (command.operation === 'start') this.managed.set(command.serverId, worker);
      }
      if (command.operation === 'stop') {
        const owned = this.managed.get(command.serverId);
        if (owned && await this.terminate(owned)) this.releaseManaged(command.serverId, owned);
      }
      this.status(command, 'failed');
      this.logger.error(`${prefix} failed`, error);
      if (command.operation === 'install' || command.operation === 'uninstall') {
        this.finishInstall(command, false, 'failed');
      }
      else if (!this.managed.has(command.serverId)) await this.report(command, 'run', {
        status: 'stopped', pid: null,
        ...(command.operation === 'stop' ? { failedCommandId: command.commandId } : {}),
      });
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.reportTimer);
    await Promise.all([...this.workers].map(worker => {
      if (this.umuWorkers.has(worker)) return this.terminate(worker);
      this.kill(worker);
    }));
    // Let active jobs persist their terminal state before closing the journal.
    for (let i = 0; (this.active || this.workers.size || this.reports.size || this.exitCleanups.size) && i < 400; i++) await Bun.sleep(50);
    if (!this.active && !this.reports.size && !this.exitCleanups.size) this.db.close();
  }
}
