import type { Request, Response } from 'express';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '../../db/client';
import { agents, games, servers, serverReadiness, type Agent, type Game, type Server } from '../../db/schema';
import { isUniqueConstraintError } from '../../db/errors';
import { BadRequestError, NotFoundError, ServiceUnavailableError } from '../../shared/errors';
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
import { triggerAgentAction } from './agent-trigger';
import type { HeartbeatInput, InstallStatusInput, RunStatusInput } from './servers.validation';
import { assertGameVisible } from '@/modules/games/games.access';
import { beginReadiness, checkReadiness, clearReadinessAfterStop, ensureReadinessDeadline, forgetReadiness, hasPendingReadiness, isReadinessVerified } from './servers.readiness';
import { logger } from '@/shared/utils/logger';

type ServerContext = {
  server: Server;
  game: Game | undefined;
  agent: Agent | undefined;
};

function startupFailureGuard(server: Server) {
  const durable = db.select().from(serverReadiness).where(eq(serverReadiness.serverId, server.id)).get();
  return { agentId: server.agentId, status: server.status, pid: server.pid,
    ...(durable ? { attemptId: durable.attemptId } : {}) };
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

/** Build the agent HTTP payload for one lifecycle operation. */
async function buildAgentPayload(
  server: Server,
  game: Game | undefined,
  operation: 'install' | 'uninstall' | 'start' | 'stop',
): Promise<Record<string, unknown>> {
  const scripts = resolveScripts(server);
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
  };
  // A server created by get-or-start may not have its own archive yet; fall
  // back to the linked game's archive so the agent always has something to
  // download.
  const archive = server.archive ?? game?.archive ?? null;

  switch (operation) {
    case 'install':
      return {
        ...base,
        ...(server.steamAppId ? { steam_app_id: server.steamAppId } : {}),
        archive: !server.steamAppId && archive ? archiveUrlForAgent(archive) : null,
        archive_checksum:
          server.steamAppId ? null : server.archiveChecksum ?? (archive ? await checksumForArchiveUrl(archive) : null),
        server_port: server.serverPort,
        max_players: server.maxPlayers,
        server_config: server.serverConfig,
        install_script: scripts.install,
        install_blockly: scripts.installBlockly,
      };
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

async function triggerLifecycle(
  req: Request,
  res: Response,
  operation: 'install' | 'uninstall' | 'start' | 'stop',
) {
  const id = parseServerId(String(req.params.id));
  const { server, game, agent } = await loadServerContext(id);

  if (!agent) throw new BadRequestError('This server has no agent assigned');
  if (operation === 'start' && (server.status !== 'stopped' || server.pid != null || server.installStatus === 'installing')) {
    res.status(202);
    return ServerResource.make(server);
  }

  const optimistic: Partial<typeof servers.$inferInsert> =
    operation === 'install'
      ? { installStatus: 'installing', isInstalled: false }
      : operation === 'uninstall'
        ? { isInstalled: false }
        : operation === 'start'
          ? { status: 'starting' }
          : { status: 'stopping' };

  // Build the payload first: a failure here must not leave an optimistic state.
  const payload = await buildAgentPayload(server, game, operation);
  let row: Server;
  if (operation === 'start') {
    const claimed = db.transaction((tx) => {
      const value = tx.update(servers).set({ status: 'starting' }).where(and(
        eq(servers.id, id), eq(servers.agentId, agent.id), eq(servers.status, 'stopped'),
        isNull(servers.pid), eq(servers.installStatus, server.installStatus),
      )).returning().get();
      if (value) ensureReadinessDeadline(value, game, tx);
      return value;
    });
    if (!claimed) {
      res.status(202);
      return ServerResource.make((await loadServerContext(id)).server);
    }
    row = claimed;
    broadcast({ type: 'server:status', payload: { id, status: row.status, pid: row.pid, agentId: row.agentId } });
  } else {
    row = await persistStatus(id, optimistic);
  }
  forgetReadiness(id);
  if (operation === 'start') beginReadiness({ server: row, game, agent });
  void triggerAgentAction(
    agent,
    `/game-servers/${id}/${operation}`,
    payload,
    {
      serverId: id,
      operation,
      previousStatus: server.status,
      previousIsInstalled: server.isInstalled,
      ...(operation === 'start' ? { failureGuard: startupFailureGuard(row) } : {}),
    },
  ).catch(() => {});

  res.status(202);
  return ServerResource.make(row);
}

export async function installServer(req: Request, res: Response) {
  const { server, game } = await loadServerContext(parseServerId(String(req.params.id)));
  if (!server.steamAppId && !server.archive && !game?.archive) {
    throw new BadRequestError('This server has no install source');
  }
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

// ── Agent-facing status reporting (agent bearer token required) ────────────

export async function updateInstallStatus(req: Request) {
  const id = parseServerId(String(req.params.id));
  const input = req.body as InstallStatusInput;

  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Server not found');
  assertAgentOwnsServer(existing, req.agent);

  let row = await persistStatus(id, {
    isInstalled: input.isInstalled,
    installStatus: input.installStatus ?? (input.isInstalled ? 'idle' : 'failed'),
  }, { agentId: req.agent?.id });

  if (req.agent) {
    noteAgentContact(req.agent.id);
    await markAgentOnline(req.agent.id);
  }

  // Atomically consume the one-shot request so a retried success report cannot
  // start the same server twice. Persist before scheduling the command.
  if (input.isInstalled && row.installStatus === 'idle') {
    const context = await loadServerContext(id);
    if (context.agent) {
      const payload = await buildAgentPayload(context.server, context.game, 'start');
      const claimed = db.transaction((tx) => {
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
          failureGuard: startupFailureGuard(row),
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
  let running = gameServers.find((s) => s.status === 'running' && onlineAgent(s));
  if (running?.agentId) {
    const current = await loadServerContext(running.id);
    running = current.server;
    let agent = current.agent;
    let port = running.serverPort ?? current.game?.queryPort ?? null;
    if (running.status !== 'running' || agent?.status !== 'online') {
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
      if (!isReadinessVerified(latest) || latest.agent?.status !== 'online') {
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
        failureGuard: startupFailureGuard(row),
      },
    ).catch(() => {});
    res.status(202);
    return { message: 'Server start triggered.', gameId, serverId: installedStopped.id };
  }

  // 4. Installing: preserve uncertain execution even if the host disconnects.
  const installing = gameServers.find((s) => s.installStatus === 'installing');
  if (installing) {
    if (!installing.autoStart) {
      await persistStatus(installing.id, { autoStart: true });
    }
    res.status(202);
    return { message: 'Server is installing; wait for the ready event.', gameId, serverId: installing.id };
  }

  // 5. Auto-install on the least-loaded online agent. Consider every online
  // agent, not just those already linked to this game's servers.
  if (!game.archive && !gameServers.some((server) => server.steamAppId || server.archive)) {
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
    .filter((candidate) => Boolean(game.archive) || gameServers.some((server) =>
      server.agentId === candidate.id && server.status === 'stopped' && Boolean(server.steamAppId || server.archive)))
    .slice()
    .sort((a, b) => (loadByAgent.get(a.id) ?? 0) - (loadByAgent.get(b.id) ?? 0))[0];

  if (agent) {
    // Never reuse a server that is already running or starting elsewhere.
    let target = gameServers.find(
      (s) => s.agentId === agent.id && s.status === 'stopped',
    );
    if (!target) {
      try {
        const [created] = await db
          .insert(servers)
          .values({
            name: `${game.name} (${agent.name})`,
            gameId,
            agentId: agent.id,
            archive: game.archive,
            // Hash once at creation; hashing a multi-GB archive on every
            // trigger would block the request.
            archiveChecksum: game.archive ? await checksumForArchiveUrl(game.archive) : null,
            autoStart: true,
            installStatus: 'installing',
          })
          .returning();
        target = created!;
        broadcast({ type: 'server:created', payload: ServerResource.make(created!) as never });
      } catch (err) {
        // Two concurrent get-or-start calls raced; use the winner's row.
        if (!isUniqueConstraintError(err)) throw err;
        [target] = await db
          .select()
          .from(servers)
          .where(and(eq(servers.gameId, gameId), eq(servers.agentId, agent.id)))
          .limit(1);
        if (!target) throw err;
        res.status(202);
        return { message: 'Server lifecycle already claimed by another request.', gameId, serverId: target.id };
      }
    } else {
      const payload = await buildAgentPayload(target, game, 'install');
      const claimed = db
        .update(servers)
        .set({
          autoStart: true,
          installStatus: 'installing',
          ...(target.archive || target.steamAppId ? {} : { archive: game.archive }),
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
