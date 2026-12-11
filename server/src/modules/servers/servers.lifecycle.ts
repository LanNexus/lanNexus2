import type { Request, Response } from 'express';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '../../db/client';
import { agents, games, servers, serverReadiness, serverRcon, type Agent, type Game, type Server } from '../../db/schema';
import { BadRequestError, ConflictError, NotFoundError, ServiceUnavailableError } from '../../shared/errors';
import { broadcast } from '../../ws';
import { noteAgentContact } from '../../ws/agent';
import { ROLES } from '../../shared/permissions';
import { ServerResource } from './servers.resource';
import { parseServerId } from './parse-id';
import {
  archiveUrlForAgent,
  checksumForArchiveUrl,
  resolveExecutable,
  resolveGamedigType,
  resolveQueryPort,
  resolveScripts,
} from './servers.service';
import { safeLifecycleRejectionCode, triggerAgentAction } from './agent-trigger';
import type { HeartbeatInput, InstallStatusInput, RunStatusInput } from './servers.validation';
import { assertGameVisible } from '@/modules/games/games.access';
import { getServerLibraryFiles } from '@/modules/library-files/library-file-links.controller';
import { LibraryFileResource } from '@/modules/library-files/library-files.resource';
import { buildRconScriptInput, getRconScriptVariableUsage } from './rcon/script-variables';
import { beginReadiness, checkReadiness, clearReadinessAfterStop, ensureReadinessDeadline, forgetReadiness, hasPendingReadiness, isReadinessVerified } from './servers.readiness';
import { logger } from '@/shared/utils/logger';

type ServerContext = {
  server: Server;
  game: Game | undefined;
  agent: Agent | undefined;
};

type LifecycleOperation = 'install' | 'uninstall' | 'start' | 'stop';
type MaintenanceAction = 'restart' | 'reinstall';
type MaintenanceRequest = {
  action: MaintenanceAction;
  commandId: string;
  agentId: number;
  gameId: string;
  timer: ReturnType<typeof setTimeout>;
  advancing: boolean;
};
const maintenance = new Map<number, MaintenanceRequest>();
const completedMaintenance = new Map<string, { serverId: number; agentId: number }>();

export function hasPendingServerMaintenance(id: number): boolean {
  return maintenance.has(id);
}

export function cancelServerMaintenance(id: number): void {
  const request = maintenance.get(id);
  if (request) clearMaintenance(id, request);
}

function clearMaintenance(id: number, request: MaintenanceRequest) {
  if (maintenance.get(id) !== request) return;
  clearTimeout(request.timer);
  maintenance.delete(id);
}

function isRepeatedMaintenanceReport(id: number, agentId: number | undefined, commandId: string | undefined) {
  const done = commandId ? completedMaintenance.get(commandId) : undefined;
  return done?.serverId === id && done.agentId === agentId;
}

type MaintenanceReport = { completedCommandId?: string; failedCommandId?: string };

function onMaintenanceReport(row: Server, agentId: number | undefined, input: MaintenanceReport, action: MaintenanceAction, confirmed: boolean) {
  const request = maintenance.get(row.id);
  if (!request || request.advancing || request.action !== action || request.agentId !== agentId) return;
  const failed = input.failedCommandId === request.commandId;
  if (!failed && (!confirmed || input.completedCommandId !== request.commandId)) return;

  completedMaintenance.set(request.commandId, { serverId: row.id, agentId: request.agentId });
  // Bound remembered receipts so a retry of the first report doesn't roll back
  // the start/install that its first delivery triggered.
  if (completedMaintenance.size > 256) completedMaintenance.delete(completedMaintenance.keys().next().value!);
  if (failed) {
    clearMaintenance(row.id, request);
    logger.warn('Server maintenance first step failed', { serverId: row.id, action });
    return;
  }

  request.advancing = true;
  void performLifecycle(row.id, action === 'restart' ? 'start' : 'install', request)
    .catch((error) => logger.warn('Server maintenance follow-up failed', { serverId: row.id, action, error: String(error) }))
    .finally(() => clearMaintenance(row.id, request));
}

function lifecycleFailureGuard(server: Server) {
  const durable = db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get();
  return { agentId: server.agentId, status: server.status, pid: server.pid,
    isInstalled: server.isInstalled, installStatus: server.installStatus, attemptId: durable?.attemptId ?? null };
}

async function loadServerContext(id: number): Promise<ServerContext> {
  const [server] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!server) throw new NotFoundError('Server not found');

  const [game] = await db.select().from(games).where(eq(games.id, server.gameId)).limit(1);
  const [agent] = server.agentId
    ? await db.select().from(agents).where(eq(agents.id, server.agentId)).limit(1)
    : [undefined];

  return { server, game, agent };
}

function usesLibraryFiles(script: string | null | undefined): boolean {
  return /\bdownloadLibraryFile\s*\(/.test(script ?? '');
}

function installArchive(server: Server | undefined, game: Game | undefined): string | null {
  if (server?.steamAppId) return null;
  // A file-based install supplies its own packages unless a server archive is explicitly set.
  return server?.archive || (!usesLibraryFiles(server?.install) ? game?.archive : null) || null;
}

function canInstall(server: Server | undefined, game: Game | undefined): boolean {
  return Boolean(server?.steamAppId || installArchive(server, game) || server?.install?.trim());
}

/** Build the agent WebSocket payload for one lifecycle operation. */
async function buildAgentPayload(
  server: Server,
  game: Game | undefined,
  operation: LifecycleOperation,
): Promise<Record<string, unknown>> {
  const scripts = resolveScripts(server);
  const script = scripts[operation === 'start' ? 'play' : operation];
  const reconUsage = getRconScriptVariableUsage(script);
  const rconSettings = reconUsage.port || reconUsage.password
    ? db.select({ port: serverRcon.port, password: serverRcon.password })
      .from(serverRcon).where(eq(serverRcon.serverId, server.id)).get()
    : undefined;
  const reconInput = buildRconScriptInput(reconUsage, rconSettings);
  const files = usesLibraryFiles(script)
    ? getServerLibraryFiles(server.id).map(file => {
        const { id, downloadUrl, originalFilename } = new LibraryFileResource(file).toArray();
        return { id, downloadUrl, originalFilename };
      })
    : undefined;
  const base = {
    game_server_id: server.id,
    gamedig_type: resolveGamedigType(server, game),
    query_port: resolveQueryPort(server, game),
    executable: resolveExecutable(server, game),
    game_id: game?.id ?? server.gameId,
    game_name: game?.name ?? '',
    game_type: game?.type ?? '',
    server_port: server.serverPort,
    max_players: server.maxPlayers,
    server_config: server.serverConfig,
    ...reconInput,
    ...(files?.length ? { library_files: files } : {}),
  };
  switch (operation) {
    case 'install': {
      if (!canInstall(server, game)) {
        throw new BadRequestError('This server needs a SteamCMD App ID, an archive, or an Install script');
      }
      const archive = installArchive(server, game);
      return {
        ...base,
        ...(server.steamAppId ? { steam_app_id: server.steamAppId } : {}),
        archive: archive ? archiveUrlForAgent(archive) : null,
        archive_checksum:
          archive ? (server.archive ? server.archiveChecksum : null) ?? await checksumForArchiveUrl(archive) : null,
        server_port: server.serverPort,
        max_players: server.maxPlayers,
        server_config: server.serverConfig,
        install_script: scripts.install,
        install_blockly: scripts.installBlockly,
      };
    }
    case 'uninstall':
      return {
        ...base,
        uninstall_script: scripts.uninstall,
        uninstall_blockly: scripts.uninstallBlockly,
      };
    case 'start':
      return {
        ...base,
        server_port: server.serverPort,
        max_players: server.maxPlayers,
        server_config: server.serverConfig,
        play_script: scripts.play,
        play_blockly: scripts.playBlockly,
      };
    case 'stop':
      return {
        ...base,
        pid: server.pid,
        stop_script: scripts.stop,
        stop_blockly: scripts.stopBlockly,
      };
  }
}

/** Persist a state change and broadcast it to clients. */
async function persistStatus(
  id: number,
  updates: Partial<typeof servers.$inferInsert>,
  report?: { agentId: number | undefined },
): Promise<Server> {
  if (Object.keys(updates).length === 0 && !report) {
    const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
    if (!existing) throw new NotFoundError('Server not found');
    return existing;
  }

  const row = db.transaction((tx) => {
    const current = tx.select().from(servers).where(eq(servers.id, id)).get();
    if (!current) throw new NotFoundError('Server not found');
    if (report) {
      assertAgentOwnsServer(current, report.agentId == null ? undefined : { id: report.agentId });
      if (current.status === 'stopping' && updates.status !== 'stopped') updates.status = 'stopping';
      if ((updates.status ?? current.status) === 'running') {
        const game = tx.select().from(games).where(eq(games.id, current.gameId)).get();
        const agent = current.agentId == null ? undefined : tx.select().from(agents).where(eq(agents.id, current.agentId)).get();
        if (resolveGamedigType(current, game) && !isReadinessVerified({
          server: { ...current, ...(updates.pid !== undefined ? { pid: updates.pid } : {}) }, game, agent,
        })) updates.status = 'starting';
      }
    }
    const updated = tx.update(servers).set(updates).where(eq(servers.id, id)).returning().get();
    if (report && updates.status === 'stopped' && updated?.status === 'stopped') clearReadinessAfterStop(id, tx);
    return updated;
  });
  if (!row) throw new NotFoundError('Server not found');
  broadcast({
    type: 'server:status',
    payload: {
      id,
      status: row.status,
      installStatus: row.installStatus,
      isInstalled: row.isInstalled,
      currentPlayers: row.currentPlayers,
      pid: row.pid,
      agentId: row.agentId,
    },
  });
  return row;
}

/** An agent that reports in is reachable again. */
async function markAgentOnline(agentId: number): Promise<void> {
  try {
    const [current] = await db
      .select({ status: agents.status })
      .from(agents)
      .where(eq(agents.id, agentId))
      .limit(1);
    if (current?.status === 'online') return;

    await db
      .update(agents)
      .set({ status: 'online', lastSeen: new Date() })
      .where(eq(agents.id, agentId));
    broadcast({ type: 'agent:online', payload: { id: agentId } }, { roles: [ROLES.ADMIN] });
  } catch { /* best effort */ }
}

/** Notify waiting clients that a server is ready to join. */
async function broadcastServerReady(server: Server): Promise<void> {
  if (server.status !== 'running') return;

  const { server: current, game, agent } = await loadServerContext(server.id);
  server = current;
  if (server.status !== 'running') return;
  if (resolveGamedigType(server, game)) return; // Only the fresh-query promotion emits ready.
  const port = server.serverPort ?? game?.queryPort ?? 0;
  if (port <= 0) return;

  broadcast({
    type: 'server:ready',
    payload: {
      gameId: server.gameId,
      server: ServerResource.make(server) as never,
      ipAddress: agent?.ip ?? '',
      serverPort: port,
    },
  });
}

/**
 * An agent may only report for a server assigned to it. Admin routes
 * authenticate separately and do not set `req.agent`, so they are unaffected.
 */
function assertAgentOwnsServer(server: Server, agent: { id: number } | undefined): void {
  if (!agent) return;
  if (server.agentId !== agent.id) {
    throw new BadRequestError('This server is assigned to another agent');
  }
}

async function performLifecycle(
  id: number,
  operation: LifecycleOperation,
  sequence?: MaintenanceAction | MaintenanceRequest,
) {
  const { server, game, agent } = await loadServerContext(id);
  const firstStep = typeof sequence === 'string' ? sequence : undefined;
  const followUp = typeof sequence === 'object' ? sequence : undefined;

  if (!agent) throw new BadRequestError('This server has no agent assigned');
  if (firstStep === 'reinstall' && !canInstall(server, game)) {
    throw new BadRequestError('This server needs an archive or an Install script before it can be reinstalled');
  }
  const runOperation = operation === 'start' || operation === 'stop';
  const canClaim = (current: Server): boolean => {
    if (current.agentId !== agent.id) throw new BadRequestError('The server assignment changed; retry the request');
    if (firstStep && current.gameId !== server.gameId) throw new ConflictError('The linked game changed; retry the request');
    if (followUp) {
      if (maintenance.get(id) !== followUp || current.agentId !== followUp.agentId || current.gameId !== followUp.gameId) {
        throw new ConflictError('Server maintenance expired or the server assignment changed');
      }
    } else if (maintenance.has(id)) {
      if (firstStep) throw new ConflictError('Server maintenance is already in progress');
      return false;
    }
    if (firstStep === 'restart' && current.status !== 'running') {
      throw new ConflictError('Only a running server can be restarted');
    }
    if (firstStep === 'reinstall' && (!current.isInstalled || current.status !== 'stopped' ||
      current.pid != null || current.installStatus === 'installing')) {
      throw new ConflictError('Stop the installed server before reinstalling');
    }
    if (runOperation && !current.isInstalled) {
      throw new BadRequestError('This server must be installed before it can be started or stopped');
    }
    if (runOperation && current.installStatus !== 'idle') {
      throw new BadRequestError('This server is not ready to start or stop; check its installation status');
    }
    if (operation === 'stop') return current.status === 'running' || current.status === 'starting';
    return current.installStatus !== 'installing' && current.status === 'stopped' && current.pid == null;
  };
  if (!canClaim(server)) return server;
  const optimistic: Partial<typeof servers.$inferInsert> =
    !runOperation
      ? { installStatus: 'installing', isInstalled: false }
      : { status: operation === 'start' ? 'starting' : 'stopping' };

  // Build the payload first: a failure here must not leave an optimistic state.
  const payload = await buildAgentPayload(server, game, operation);
  const { row, previous } = db.transaction((tx) => {
    const current = tx.select().from(servers).where(eq(servers.id, id)).get();
    if (!current) throw new NotFoundError('Server not found');
    if (!canClaim(current)) return { row: current };
    if (firstStep && maintenance.size >= 64) throw new ServiceUnavailableError('Server maintenance is busy; retry shortly');
    // The stop payload includes the PID; don't dispatch it for a different process.
    if (operation === 'stop') payload.pid = current.pid;
    const row = tx.update(servers).set(optimistic).where(eq(servers.id, id)).returning().get()!;
    if (operation === 'start') ensureReadinessDeadline(row, game, tx);
    return { row, previous: current };
  });
  if (!previous) return row;

  let request: MaintenanceRequest | undefined;
  if (firstStep) {
    request = {
      action: firstStep, commandId: crypto.randomUUID(), agentId: agent.id, gameId: row.gameId, advancing: false,
      timer: setTimeout(() => {
        clearMaintenance(id, request!);
        logger.warn('Server maintenance confirmation timed out', { serverId: id, action: firstStep });
      }, 15 * 60_000),
    };
    request.timer.unref();
    maintenance.set(id, request);
  } else if (followUp) clearMaintenance(id, followUp);

  forgetReadiness(id);
  const failureGuard = lifecycleFailureGuard(row);
  broadcast({ type: 'server:status', payload: {
    id, status: row.status, pid: row.pid, agentId: row.agentId,
    installStatus: row.installStatus, isInstalled: row.isInstalled,
  } });
  if (operation === 'start') beginReadiness({ server: row, game, agent });
  const delivery = await triggerAgentAction(
    agent,
    `/game-servers/${id}/${operation}`,
    payload,
    {
      serverId: id,
      operation,
      previousStatus: previous.status,
      previousIsInstalled: previous.isInstalled,
      previousInstallStatus: previous.installStatus,
      failureGuard,
      completionCommandId: request?.commandId,
    },
  );
  if (request && (delivery.status === 'rejected' || delivery.status === 'unavailable')) clearMaintenance(id, request);
  if (delivery.status === 'unavailable') {
    switch (delivery.reason) {
      case 'MISSING_IDENTITY':
        throw new ServiceUnavailableError('The assigned agent has no registered identity');
      case 'NO_OPEN_AUTHENTICATED_SOCKET':
        throw new ServiceUnavailableError('The assigned agent has no authenticated WebSocket connection. Wait for it to reconnect and retry.');
      case 'MISSING_LIFECYCLE_CAPABILITY':
        throw new ServiceUnavailableError('The assigned agent is connected but does not accept lifecycle commands');
      case 'MISSING_COMPLETION_CAPABILITY':
        throw new ServiceUnavailableError('Update the assigned agent before using Restart or Reinstall');
      case 'PENDING_CAPACITY':
        throw new ServiceUnavailableError('Lifecycle command delivery is busy. Retry shortly.');
      default:
        throw new ServiceUnavailableError('The assigned agent is unavailable for lifecycle commands');
    }
  }
  if (delivery.status === 'rejected') {
    throw new ConflictError(delivery.code === 'NOT_INSTALLED'
      ? 'The assigned agent has no installed copy of this server.'
      : `The assigned agent rejected the ${operation} command (${safeLifecycleRejectionCode(delivery.code)}).`);
  }

  const current = db.select().from(servers).where(eq(servers.id, id)).get();
  if (!current) throw new NotFoundError('Server not found');
  return current;
}

async function triggerLifecycle(req: Request, res: Response, operation: LifecycleOperation, action?: MaintenanceAction) {
  const id = parseServerId(String(req.params.id));
  const row = await performLifecycle(id, operation, action);
  res.status(202);
  return ServerResource.forViewer(row, req.user?.role);
}

export function installServer(req: Request, res: Response) {
  return triggerLifecycle(req, res, 'install');
}

export function uninstallServer(req: Request, res: Response) {
  return triggerLifecycle(req, res, 'uninstall');
}

export function startServer(req: Request, res: Response) {
  return triggerLifecycle(req, res, 'start');
}

export function stopServer(req: Request, res: Response) {
  return triggerLifecycle(req, res, 'stop');
}

export function restartServer(req: Request, res: Response) {
  return triggerLifecycle(req, res, 'stop', 'restart');
}

export function reinstallServer(req: Request, res: Response) {
  return triggerLifecycle(req, res, 'uninstall', 'reinstall');
}

// ── Agent-facing status reporting (agent bearer token required) ────────────

export async function updateInstallStatus(req: Request) {
  const id = parseServerId(String(req.params.id));
  const input = req.body as InstallStatusInput;

  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Server not found');
  assertAgentOwnsServer(existing, req.agent);
  if (isRepeatedMaintenanceReport(id, req.agent?.id, input.completedCommandId ?? input.failedCommandId)) return ServerResource.make(existing);

  let row = await persistStatus(id, {
    isInstalled: input.isInstalled,
    installStatus: input.installStatus ?? (input.isInstalled ? 'idle' : 'failed'),
  }, { agentId: req.agent?.id });
  onMaintenanceReport(row, req.agent?.id, input, 'reinstall',
    !row.isInstalled && row.installStatus === 'idle');

  if (req.agent) {
    noteAgentContact(req.agent.id);
    await markAgentOnline(req.agent.id);
  }

  // Atomically consume the one-shot request so a retried success report cannot
  // start the same server twice. Persist before scheduling the command.
  if (input.isInstalled && row.installStatus === 'idle' && !maintenance.has(id)) {
    const context = await loadServerContext(id);
    if (context.agent) {
      const payload = await buildAgentPayload(context.server, context.game, 'start');
      const claimed = db.transaction((tx) => {
        if (maintenance.has(id)) return;
        const value = tx.update(servers).set({ autoStart: false, status: 'starting' })
          .where(and(eq(servers.id, id), eq(servers.autoStart, true), eq(servers.status, 'stopped'), eq(servers.agentId, context.agent!.id),
            eq(servers.installStatus, 'idle'), eq(servers.isInstalled, true), isNull(servers.pid)))
          .returning().get();
        if (value) ensureReadinessDeadline(value, context.game, tx);
        return value;
      });
      if (claimed) {
        row = claimed;
        broadcast({ type: 'server:status', payload: { id, status: row.status, autoStart: false } });
        forgetReadiness(id);
        beginReadiness({ ...context, server: row });
        void triggerAgentAction(context.agent, `/game-servers/${id}/start`, payload, {
          serverId: id, operation: 'start', previousStatus: 'stopped', previousIsInstalled: true,
          failureGuard: lifecycleFailureGuard(row),
        }).catch(() => {});
      }
    }
  }

  return ServerResource.make(row);
}

export async function updateRunStatus(req: Request) {
  const id = parseServerId(String(req.params.id));
  const input = req.body as RunStatusInput;

  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Server not found');
  assertAgentOwnsServer(existing, req.agent);

  const context = await loadServerContext(id);
  if (isRepeatedMaintenanceReport(id, req.agent?.id, input.completedCommandId ?? input.failedCommandId)) {
    return ServerResource.make(context.server);
  }
  const configured = !!resolveGamedigType(existing, context.game);
  const row = await persistStatus(id, {
    status: input.status,
    currentPlayers: input.currentPlayers ?? existing.currentPlayers,
    ...(input.maxPlayers !== undefined ? { maxPlayers: input.maxPlayers } : {}),
    ...(input.pid !== undefined ? { pid: input.pid } : {}),
    // A stopped server never keeps a stale PID.
    ...(input.status === 'stopped' ? { pid: null } : {}),
    // A running server must be installed; reconcile a lost install report.
    ...(input.status === 'running' ? { isInstalled: true, installStatus: 'idle' } : {}),
  }, { agentId: req.agent?.id });

  if (req.agent) {
    noteAgentContact(req.agent.id);
    await markAgentOnline(req.agent.id);
  }

  if (row.status === 'starting' && configured) {
    beginReadiness({ ...context, server: row });
    void checkReadiness(id).catch((error) => logger.error('Readiness check failed', { serverId: id, error: String(error) }));
  } else if (row.status !== 'running') forgetReadiness(id);
  if (row.status === 'running' && !configured) logger.debug('Process running without GameDig verification; endpoint health is unverified', { serverId: id });
  onMaintenanceReport(row, req.agent?.id, input, 'restart', row.status === 'stopped');
  await broadcastServerReady(row);

  return ServerResource.make(row);
}

export async function heartbeat(req: Request) {
  const id = parseServerId(String(req.params.id));
  const input = req.body as HeartbeatInput;

  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Server not found');
  assertAgentOwnsServer(existing, req.agent);

  const updates: Partial<typeof servers.$inferInsert> = {};
  if (input.currentPlayers !== undefined) updates.currentPlayers = input.currentPlayers;
  const context = await loadServerContext(id);
  const configured = !!resolveGamedigType(existing, context.game);
  if (input.status !== undefined) updates.status = input.status;
  if (input.status === 'stopped') updates.pid = null;
  if (input.status === 'running') {
    updates.isInstalled = true;
    updates.installStatus = 'idle';
  }

  const row = await persistStatus(id, updates, { agentId: req.agent?.id });
  if (req.agent) {
    noteAgentContact(req.agent.id);
    await markAgentOnline(req.agent.id);
  }
  if (row.status === 'starting' && configured) {
    beginReadiness({ ...context, server: row });
    void checkReadiness(id).catch((error) => logger.error('Readiness check failed', { serverId: id, error: String(error) }));
  } else if (row.status !== 'running') forgetReadiness(id);
  await broadcastServerReady(row);
  return ServerResource.make(row);
}

// ── Get or start ────────────────────────────────────────────────────────────

/**
 * Called by a game client (the `get_or_start_server` block runtime). Returns
 * 200 with connection details when a server is already running, 202 when the
 * client should wait for the `server:ready` WebSocket event, and 503 when no
 * agent can host the server.
 */
export async function getOrStart(req: Request, res: Response) {
  const gameId = String(req.params.id);
  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  assertGameVisible(req, game);

  const gameServers = await db.select().from(servers).where(eq(servers.gameId, gameId));
  const agentIds = [
    ...new Set(gameServers.map((s) => s.agentId).filter((v): v is number => v != null)),
  ];
  const agentRows =
    agentIds.length > 0
      ? await db.select().from(agents).where(inArray(agents.id, agentIds))
      : [];
  const agentById = new Map(agentRows.map((a) => [a.id, a]));

  const onlineAgent = (s: Server) =>
    s.agentId != null && agentById.get(s.agentId)?.status === 'online';

  // 1. Already running on an online agent.
  let running = gameServers.find((s) => s.status === 'running' && onlineAgent(s) && !maintenance.has(s.id));
  if (running?.agentId) {
    const current = await loadServerContext(running.id);
    running = current.server;
    let agent = current.agent;
    let port = running.serverPort ?? current.game?.queryPort ?? null;
    if (running.status !== 'running' || agent?.status !== 'online' || maintenance.has(running.id)) {
      res.status(202);
      return { message: 'Server execution changed; wait for readiness.', gameId, serverId: running.id };
    }
    const configured = !!resolveGamedigType(running, current.game);
    if (configured) {
      beginReadiness(current);
      const ready = await checkReadiness(running.id, true);
      if (!ready) {
        if (!hasPendingReadiness(running.id)) {
          res.setHeader('Retry-After', '1');
          throw new ServiceUnavailableError('Readiness recheck is deferred; retry after one second');
        }
        res.status(202);
        return { message: 'Server endpoint is not yet verified; wait for the ready event.', gameId, serverId: running.id };
      }
      const latest = await loadServerContext(running.id);
      if (!isReadinessVerified(latest) || latest.agent?.status !== 'online' || maintenance.has(latest.server.id)) {
        res.status(202);
        return { message: 'Server verification changed; wait for readiness.', gameId, serverId: running.id };
      }
      running = latest.server;
      agent = latest.agent;
      port = running.serverPort ?? latest.game?.queryPort ?? null;
    }
    if (agent && port) {
      if (!configured) broadcast({
        type: 'server:ready',
        payload: {
          gameId,
          server: ServerResource.make(running) as never,
          ipAddress: agent.ip,
          serverPort: port,
        },
      });
      res.status(200);
      return {
        ipAddress: agent.ip,
        serverPort: port,
        maxPlayers: running.maxPlayers,
        gameId,
        serverId: running.id,
        connect: `${agent.ip}:${port}`,
      };
    }
  }

  // 2. Uncertain execution never authorizes a second launch or host failover.
  const maintained = gameServers.find((server) => maintenance.has(server.id));
  if (maintained) {
    res.status(202);
    return { message: 'Server maintenance is in progress.', gameId, serverId: maintained.id };
  }
  const starting = gameServers.find((s) => s.status === 'starting' || s.status === 'stopping' || s.status === 'running' || s.pid != null);
  if (starting) {
    if (starting.status === 'starting' || starting.status === 'running') {
      beginReadiness({ server: starting, game, agent: starting.agentId == null ? undefined : agentById.get(starting.agentId) }, true);
      void checkReadiness(starting.id).catch((error) => logger.error('Readiness check failed', { serverId: starting.id, error: String(error) }));
    }
    res.status(202);
    return { message: 'Server execution is pending or stopping; wait for agent confirmation.', gameId, serverId: starting.id };
  }

  // 3. Installed and stopped: start it.
  const installedStopped = gameServers.find(
    (s) => s.isInstalled && s.status === 'stopped' && s.installStatus === 'idle' && onlineAgent(s),
  );
  if (installedStopped?.agentId) {
    const agent = agentById.get(installedStopped.agentId);
    if (!agent) throw new BadRequestError('The assigned agent is no longer available');
    const payload = await buildAgentPayload(installedStopped, game, 'start');
    const row = db.transaction((tx) => {
      if (maintenance.has(installedStopped.id)) return;
      const value = tx.update(servers).set({ status: 'starting' }).where(and(
        eq(servers.id, installedStopped.id), eq(servers.status, 'stopped'), eq(servers.agentId, agent.id),
        eq(servers.installStatus, 'idle'), eq(servers.isInstalled, true), isNull(servers.pid),
      )).returning().get();
      if (value) ensureReadinessDeadline(value, game, tx);
      return value;
    });
    if (!row) {
      res.status(202);
      return { message: 'Server lifecycle already in progress.', gameId, serverId: installedStopped.id };
    }
    broadcast({ type: 'server:status', payload: { id: row.id, status: row.status, pid: row.pid, agentId: row.agentId } });
    forgetReadiness(row.id);
    beginReadiness({ server: row, game, agent });
    void triggerAgentAction(
      agent,
      `/game-servers/${installedStopped.id}/start`,
      payload,
      {
        serverId: installedStopped.id,
        operation: 'start',
        previousStatus: installedStopped.status,
        previousIsInstalled: installedStopped.isInstalled,
        failureGuard: lifecycleFailureGuard(row),
      },
    ).catch(() => {});
    res.status(202);
    return { message: 'Server start triggered.', gameId, serverId: installedStopped.id };
  }

  // 4. Installing: preserve uncertain execution even if the host disconnects.
  const installing = gameServers.find((s) => s.installStatus === 'installing');
  if (installing) {
    if (!installing.autoStart && !maintenance.has(installing.id)) {
      await persistStatus(installing.id, { autoStart: true });
    }
    res.status(202);
    return { message: 'Server is installing; wait for the ready event.', gameId, serverId: installing.id };
  }

  // 5. Auto-install on the least-loaded online agent. Consider every online
  // agent, not just those already linked to this game's servers.
  const stoppedByAgent = new Map(gameServers.filter(s => s.status === 'stopped' && s.agentId !== null && canInstall(s, game))
    .map(s => [s.agentId, s]));
  if (!game.archive && !gameServers.some(s => canInstall(s, game))) {
    throw new BadRequestError('This game has no server install source');
  }

  const allServers = await db
    .select({ agentId: servers.agentId, status: servers.status })
    .from(servers);
  const loadByAgent = new Map<number, number>();
  for (const s of allServers) {
    if (s.agentId && (s.status === 'running' || s.status === 'starting')) {
      loadByAgent.set(s.agentId, (loadByAgent.get(s.agentId) ?? 0) + 1);
    }
  }
  const onlineAgents = await db
    .select()
    .from(agents)
    .where(eq(agents.status, 'online'));
  const agent = onlineAgents
    .filter(candidate => canInstall(stoppedByAgent.get(candidate.id), game))
    .sort((a, b) => (loadByAgent.get(a.id) ?? 0) - (loadByAgent.get(b.id) ?? 0))[0];

  if (agent) {
    // Never reuse a server that is already running or starting elsewhere.
    let target = stoppedByAgent.get(agent.id);
    if (!target) {
      const archiveChecksum = game.archive ? await checksumForArchiveUrl(game.archive) : null;
      const claim = db.transaction((tx) => {
        const existing = tx.select().from(servers).where(and(
          eq(servers.gameId, gameId), eq(servers.agentId, agent.id),
        )).get();
        if (existing) return { server: existing, created: false };
        const created = tx.insert(servers)
          .values({
            name: `${game.name} (${agent.name})`,
            gameId,
            agentId: agent.id,
            archive: game.archive,
            archiveChecksum,
            autoStart: true,
            installStatus: 'installing',
          })
          .returning().get()!;
        return { server: created, created: true };
      });
      target = claim.server;
      if (!claim.created) {
        res.status(202);
        return { message: 'Server lifecycle already claimed by another request.', gameId, serverId: target.id };
      }
      broadcast({ type: 'server:created', payload: ServerResource.make(target) as never });
    } else {
      const archive = installArchive(target, game);
      const payload = await buildAgentPayload(target, game, 'install');
      if (maintenance.has(target.id)) {
        res.status(202);
        return { message: 'Server maintenance is in progress.', gameId, serverId: target.id };
      }
      const claimed = db
        .update(servers)
        .set({
          autoStart: true,
          installStatus: 'installing',
          ...(!target.archive && archive ? { archive } : {}),
        })
        .where(and(eq(servers.id, target.id), eq(servers.agentId, agent.id), eq(servers.status, 'stopped'),
          or(eq(servers.installStatus, 'idle'), eq(servers.installStatus, 'failed')), eq(servers.isInstalled, false), isNull(servers.pid)))
        .returning().get();
      if (!claimed) {
        res.status(202);
        return { message: 'Server lifecycle already in progress.', gameId, serverId: target.id };
      }
      void triggerAgentAction(agent, `/game-servers/${target.id}/install`, payload, {
        serverId: target.id, operation: 'install', previousStatus: target.status, previousIsInstalled: target.isInstalled,
        failureGuard: lifecycleFailureGuard(claimed),
      }).catch(() => {});
      broadcast({ type: 'server:status', payload: { id: target.id, installStatus: 'installing', autoStart: true } });
      res.status(202);
      return { message: 'Server install triggered.', gameId, serverId: target.id };
    }

    // Capture the pre-trigger state for failure recovery.
    const previousStatus = target.status;
    const previousIsInstalled = target.isInstalled;

    const [row] = await db.select().from(servers).where(eq(servers.id, target.id)).limit(1);
    const payload = await buildAgentPayload(row ?? target, game, 'install');
    void triggerAgentAction(
      agent,
      `/game-servers/${target.id}/install`,
      payload,
      {
        serverId: target.id,
        operation: 'install',
        previousStatus,
        previousIsInstalled,
        failureGuard: lifecycleFailureGuard(target),
      },
    ).catch(() => {});
    broadcast({
      type: 'server:status',
      payload: { id: target.id, installStatus: 'installing', autoStart: true },
    });
    res.status(202);
    return { message: 'Server install triggered.', gameId, serverId: target.id };
  }

  // 6. Nothing can host this game.
  broadcast({ type: 'server:unavailable', payload: { gameId } });
  throw new ServiceUnavailableError('No agents are available to host this game server');
}
