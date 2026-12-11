import { and, eq, isNull } from 'drizzle-orm';
import { isIP } from 'node:net';
import { db } from '@/db/client';
import { agents, games, servers, serverReadiness, type Agent, type Game, type Server } from '@/db/schema';
import { env } from '@/config';
import { logger } from '@/shared/utils/logger';
import { broadcast } from '@/ws';
import { queryGameServer } from '@/modules/query/gamedig.service';
import { triggerAgentAction } from './agent-trigger';
import { resolveExecutable, resolveGamedigType, resolveQueryPort, resolveScripts } from './servers.service';
import { ServerResource } from './servers.resource';

export type ReadinessContext = { server: Server; game: Game | undefined; agent: Agent | undefined };
type Attempt = {
  attemptId: string;
  key: string;
  readonly deadline: number;
  nextPoll: number;
  verified: boolean;
  flight?: Promise<boolean>;
};
const attempts = new Map<number, Attempt>();
// Keep the physical query slot across generation invalidation. An old query
// must finish/clean up before a new PID/config generation can query this server.
const flights = new Map<number, Promise<boolean>>();
// Physical query backoff survives verified-attempt replacement, PID/config
// changes and explicit cancellation. It is not a readiness certificate.
const completedAt = new Map<number, number>();
const MAX_PENDING = 64;
const MAX_CONCURRENT = 4;
const MAX_VERIFIED = 256;
let active = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let scanning = false;
let coordinatorEpoch = 0;

export function readinessKey({ server, game, agent }: ReadinessContext): string {
  return JSON.stringify([server.gameId, server.agentId, server.pid, agent?.ip,
    resolveGamedigType(server, game), resolveQueryPort(server, game), server.serverPort]);
}

function load(id: number): ReadinessContext | undefined {
  const server = db.select().from(servers).where(eq(servers.id, id)).get();
  if (!server) return;
  const game = db.select().from(games).where(eq(games.id, server.gameId)).get();
  const agent = server.agentId == null ? undefined : db.select().from(agents).where(eq(agents.id, server.agentId)).get();
  return { server, game, agent };
}

function statusEvent(server: Server): void {
  broadcast({ type: 'server:status', payload: {
    id: server.id, status: server.status, pid: server.pid, agentId: server.agentId,
    isInstalled: server.isInstalled, installStatus: server.installStatus,
    currentPlayers: server.currentPlayers,
  } });
}

export function forgetReadiness(id: number): void {
  attempts.delete(id);
}

type ReadinessDatabase = Pick<typeof db, 'select' | 'insert' | 'delete'>;

/** Must be called inside the same transaction as the startup claim. Conflict
 * never renews a pending budget, including across restarts and target changes. */
export function ensureReadinessDeadline(
  server: Server, game: Game | undefined,
  database: ReadinessDatabase = db, expired = false,
): typeof serverReadiness.$inferSelect | undefined {
  if (!resolveGamedigType(server, game)) return;
  database.insert(serverReadiness).values({ serverId: server.id, attemptId: crypto.randomUUID(),
    deadlineMs: expired ? Date.now() - 1 : Date.now() + env.SERVER_STARTING_TIMEOUT_MS,
  }).onConflictDoNothing({ target: serverReadiness.serverId }).run();
  return database.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get();
}

/** Only authenticated termination confirmation clears an unfinished budget. */
export function clearReadinessAfterStop(id: number, database: ReadinessDatabase = db): void {
  database.delete(serverReadiness).where(eq(serverReadiness.serverId, id)).run();
  forgetReadiness(id);
}

export function isReadinessVerified(context: ReadinessContext): boolean {
  const attempt = attempts.get(context.server.id);
  return !!attempt?.verified && attempt.key === readinessKey(context) && context.server.status === 'running';
}

export function hasPendingReadiness(id: number): boolean {
  const attempt = attempts.get(id);
  if (!attempt || attempt.verified) return false;
  const context = load(id);
  const durable = db.select().from(serverReadiness).where(eq(serverReadiness.serverId, id)).get();
  return !!context && context.server.status === 'starting'
    && readinessKey(context) === attempt.key && durable?.attemptId === attempt.attemptId;
}

/** Compare all query inputs again inside the write transaction. A successful
 * endpoint query does not prove PID ownership; it only verifies this generation's
 * stored endpoint. Never use GameDig's remote-supplied connect address. */
function transition(id: number, attempt: Attempt, status: 'starting' | 'running' | 'stopping', registered = true): ReadinessContext | undefined {
  return db.transaction((tx) => {
    if (registered && attempts.get(id) !== attempt) return;
    const durable = tx.select().from(serverReadiness).where(eq(serverReadiness.serverId, id)).get();
    if (!durable || durable.attemptId !== attempt.attemptId) return;
    const server = tx.select().from(servers).where(eq(servers.id, id)).get();
    if (!server || !['starting', 'running'].includes(server.status)) return;
    const game = tx.select().from(games).where(eq(games.id, server.gameId)).get();
    const agent = server.agentId == null ? undefined : tx.select().from(agents).where(eq(agents.id, server.agentId)).get();
    if (readinessKey({ server, game, agent }) !== attempt.key) return;
    const row = tx.update(servers).set({ status }).where(and(
      eq(servers.id, id), eq(servers.status, server.status),
      server.pid == null ? isNull(servers.pid) : eq(servers.pid, server.pid),
    )).returning().get();
    if (row && status === 'running') tx.delete(serverReadiness).where(and(
      eq(serverReadiness.serverId, id), eq(serverReadiness.attemptId, attempt.attemptId),
    )).run();
    return row ? { server: row, game, agent } : undefined;
  });
}

async function requestStop(id: number, attempt: Attempt, reason: string, registered = true): Promise<void> {
  const context = transition(id, attempt, 'stopping', registered);
  if (!context) return;
  if (attempts.get(id) === attempt) attempts.delete(id);
  statusEvent(context.server);
  logger.warn('Server readiness failed; requesting managed stop (PID retained until agent confirmation)', { serverId: id, reason });
  if (!context.agent) return;
  const { server, game, agent } = context;
  const scripts = resolveScripts(server);
  // Keep stopping even on explicit dispatch failure: restoring running here
  // would advertise an endpoint which has never passed readiness verification.
  await triggerAgentAction(agent, `/game-servers/${id}/stop`, {
    game_server_id: id, game_id: server.gameId, game_name: game?.name ?? '', game_type: game?.type ?? '',
    gamedig_type: resolveGamedigType(server, game), query_port: resolveQueryPort(server, game),
    executable: resolveExecutable(server, game), pid: server.pid,
    server_port: server.serverPort, max_players: server.maxPlayers, server_config: server.serverConfig,
    stop_script: scripts.stop, stop_blockly: scripts.stopBlockly,
  }, { serverId: id, operation: 'stop', preserveStateOnFailure: true });
}

/** Admit one immutable-deadline startup generation. PID arrival is part of the
 * same attempt, not a reason to renew its deadline. */
function admit(id: number, candidate: Attempt, stopOnOverflow: boolean): boolean {
  const previous = attempts.get(id);
  const increasesPending = !previous || previous.verified;
  if (increasesPending && [...attempts.values()].filter((a) => !a.verified).length >= MAX_PENDING) {
    // Revalidation driven by ordinary clients must never stop a healthy server
    // just because the shared readiness queue is full.
    if (stopOnOverflow) void requestStop(id, candidate, 'readiness queue capacity exceeded', false).catch(logError);
    return false;
  }
  attempts.set(id, candidate);
  return true;
}

export function beginReadiness(context: ReadinessContext, _recovery = false): boolean {
  // Callers may resume after an await with a pre-promotion/pre-stop snapshot.
  // Admission and durable creation must use one current, synchronous DB read.
  const canonical = load(context.server.id);
  if (!canonical || !['starting', 'running'].includes(canonical.server.status)) return false;
  context = canonical;
  if (!resolveGamedigType(context.server, context.game)) return false;
  const { server } = context;
  const key = readinessKey(context);
  const old = attempts.get(server.id);
  if (old?.key === key && (!old.verified || server.status === 'running')) return true;
  const increasesPending = !old || old.verified;
  const full = increasesPending && [...attempts.values()].filter((a) => !a.verified).length >= MAX_PENDING;
  if (full && (old || server.status !== 'starting')) return false;
  // Every authorized startup claim persists its budget first. A starting row
  // without one is legacy/uncertain execution, not permission for a new budget.
  const durable = ensureReadinessDeadline(server, context.game, db, server.status === 'starting');
  if (!durable) return false;
  const attempt: Attempt = { key, attemptId: durable.attemptId, deadline: durable.deadlineMs, nextPoll: 0, verified: false };
  return admit(server.id, attempt, !old && server.status === 'starting');
}

function logError(error: unknown): void {
  logger.error('Server readiness coordinator error', { error: String(error) });
}

/** Fresh, single-flight probe. No positive status-cache entry can certify a
 * launch. GameDig owns and cleans up its actual attempt timeout (no Promise.race). */
export async function checkReadiness(id: number, revalidate = false): Promise<boolean> {
  const epoch = coordinatorEpoch;
  const context = await load(id);
  if (epoch !== coordinatorEpoch) return false;
  if (!context || !['starting', 'running'].includes(context.server.status)) {
    forgetReadiness(id);
    return false;
  }
  if (!beginReadiness(context)) return false;
  let attempt = attempts.get(id);
  if (!attempt || attempt.key !== readinessKey(context)) return false;
  const flight = flights.get(id);
  if (flight) return flight;
  if (attempt.verified && !revalidate) return true;
  if (!attempt.verified && Date.now() >= attempt.deadline) {
    await requestStop(id, attempt, 'startup deadline expired');
    return false;
  }
  if (Date.now() < (completedAt.get(id) ?? 0) + 1000) return false;
  if (attempt.verified) {
    // A legacy/existing running endpoint must pass a new query for get-or-start.
    if ([...attempts.values()].filter((a) => !a.verified).length >= MAX_PENDING) return false;
    const durable = ensureReadinessDeadline(context.server, context.game);
    if (!durable) return false;
    attempt = { key: attempt.key, attemptId: durable.attemptId, deadline: durable.deadlineMs, nextPoll: 0, verified: false };
    if (!admit(id, attempt, false)) return false;
  }
  if (Date.now() >= attempt.deadline) {
    await requestStop(id, attempt, 'startup deadline expired');
    return false;
  }
  if (active >= MAX_CONCURRENT || Date.now() < attempt.nextPoll) return false;
  active++;
  attempt.flight = (async () => {
    // Publish the single-flight slot even when validation returns synchronously.
    await Promise.resolve();
    try {
      const current = transition(id, attempt, 'starting');
      // The transactional read validates cancellation before querying.
      if (!current) return false;
      statusEvent(current.server);
      if (!current.agent?.ip || !isIP(current.agent.ip) || !current.server.pid) {
        logger.warn('Server readiness requires a reported PID and the assigned agent stored IP', { serverId: id });
        return false;
      }
      const type = resolveGamedigType(current.server, current.game);
      const port = resolveQueryPort(current.server, current.game);
      if (!type || !port) {
        logger.warn('Server readiness requires a resolved GameDig type and query port', { serverId: id });
        return false;
      }
      await queryGameServer({ type, host: current.agent.ip, port,
        socketTimeout: 1000, attemptTimeout: Math.max(1, Math.min(2500, attempt.deadline - Date.now())),
        // Installed GameDig uses `maxRetries || default`, and 1 is ONE attempt.
        maxRetries: 1,
      }, { fresh: true });
      if (Date.now() >= attempt.deadline) return false;
      const promoted = transition(id, attempt, 'running');
      if (!promoted) return false;
      attempt.verified = true;
      let verifiedCount = [...attempts.values()].filter((a) => a.verified).length;
      for (const [verifiedId, value] of attempts) {
        if (verifiedCount <= MAX_VERIFIED) break;
        if (value.verified && verifiedId !== id) { attempts.delete(verifiedId); verifiedCount--; }
      }
      statusEvent(promoted.server);
      const connectPort = promoted.server.serverPort ?? promoted.game?.queryPort ?? 0;
      if (connectPort > 0) broadcast({ type: 'server:ready', payload: {
        gameId: promoted.server.gameId, server: ServerResource.make(promoted.server) as never,
        ipAddress: promoted.agent?.ip ?? '', serverPort: connectPort,
      } });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('Server not ready; query will retry until startup deadline', {
        serverId: id, error: message,
        ...(message.includes('private or reserved') ? {
          policy: 'GAMEDIG_SSRF_DENY_PRIVATE blocks this endpoint; a LAN administrator must explicitly configure the existing policy option',
        } : {}),
      });
      return false;
    } finally {
      active--;
      completedAt.set(id, Date.now());
      for (const [completedId, timestamp] of completedAt) {
        if (timestamp + 1000 <= Date.now()) completedAt.delete(completedId);
      }
      flights.delete(id);
      attempt.flight = undefined;
      attempt.nextPoll = Date.now() + 1000;
      if (!attempt.verified && Date.now() >= attempt.deadline) await requestStop(id, attempt, 'startup deadline expired');
    }
  })();
  flights.set(id, attempt.flight);
  return attempt.flight;
}

export function recoverUnassignedServers(): number {
  return db.transaction((tx) => {
    const rows = tx.select().from(servers).where(isNull(servers.agentId)).all();
    let repaired = 0;
    for (const row of rows) {
      const readiness = tx.select({ id: serverReadiness.serverId }).from(serverReadiness)
        .where(eq(serverReadiness.serverId, row.id)).get();
      if (row.status === 'stopped' && row.installStatus === 'idle' && !row.isInstalled &&
          row.pid === null && row.currentPlayers === null && !readiness) continue;
      tx.update(servers).set({ status: 'stopped', installStatus: 'idle', isInstalled: false,
        pid: null, currentPlayers: null, autoStart: false }).where(eq(servers.id, row.id)).run();
      tx.delete(serverReadiness).where(eq(serverReadiness.serverId, row.id)).run();
      repaired++;
    }
    return repaired;
  });
}

export function startReadinessCoordinator(): void {
  if (timer) return;
  const repaired = recoverUnassignedServers();
  if (repaired) logger.warn('Reset lifecycle state for unassigned servers', { count: repaired });
  const epoch = ++coordinatorEpoch;
  const scan = async () => {
    if (scanning) return;
    scanning = true;
    try {
      const rows = db.select().from(servers).all();
      const ids = new Set(rows.map((s) => s.id));
      for (const id of attempts.keys()) if (!ids.has(id)) forgetReadiness(id);
      for (const [id, timestamp] of completedAt) if (!ids.has(id) || timestamp + 1000 <= Date.now()) completedAt.delete(id);
      for (const server of rows) {
        if (epoch !== coordinatorEpoch) return;
        if (!['starting', 'running'].includes(server.status)) { forgetReadiness(server.id); continue; }
        const context = await load(server.id);
        if (!context || !resolveGamedigType(context.server, context.game)) { forgetReadiness(server.id); continue; }
        beginReadiness(context, true);
        if (!isReadinessVerified(context)) void checkReadiness(server.id).catch(logError);
      }
    } finally { scanning = false; }
  };
  void scan().catch(logError);
  timer = setInterval(() => { void scan().catch(logError); }, 500);
  timer.unref();
}

export function stopReadinessCoordinator(): void {
  coordinatorEpoch++;
  if (timer) clearInterval(timer);
  timer = undefined;
  attempts.clear(); // In-flight queries may finish, but can no longer promote.
  completedAt.clear();
}
