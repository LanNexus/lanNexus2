import type { Request, Response } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/client';
import { agents, games, servers, type Agent, type Game, type Server } from '../../db/schema';
import { isUniqueConstraintError } from '../../db/errors';
import { BadRequestError, NotFoundError, ServiceUnavailableError } from '../../shared/errors';
import { broadcast } from '../../ws';
import { env } from '../../config';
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

type ServerContext = {
  server: Server;
  game: Game | undefined;
  agent: Agent | undefined;
};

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
  const scripts = resolveScripts(server, game);
  const base = {
    game_server_id: server.id,
    gamedig_type: resolveGamedigType(server, game),
    query_port: resolveQueryPort(server, game),
    executable: resolveExecutable(server, game),
  };
  // A server created by get-or-start may not have its own archive yet; fall
  // back to the linked game's archive so the agent always has something to
  // download.
  const archive = server.archive ?? game?.archive ?? null;

  switch (operation) {
    case 'install':
      return {
        ...base,
        archive: archive ? archiveUrlForAgent(archive) : null,
        archive_checksum:
          server.archiveChecksum ?? (archive ? await checksumForArchiveUrl(archive) : null),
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
): Promise<Server> {
  if (Object.keys(updates).length === 0) {
    const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
    if (!existing) throw new NotFoundError('Server not found');
    return existing;
  }

  await db.update(servers).set(updates).where(eq(servers.id, id));
  const [row] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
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

  const { game, agent } = await loadServerContext(server.id);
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
  const row = await persistStatus(id, optimistic);
  void triggerAgentAction(
    agent,
    `/game-servers/${id}/${operation}`,
    payload,
    {
      serverId: id,
      operation,
      previousStatus: server.status,
      previousIsInstalled: server.isInstalled,
    },
  ).catch(() => {});

  res.status(202);
  return ServerResource.make(row);
}

export async function installServer(req: Request, res: Response) {
  const { server, game } = await loadServerContext(parseServerId(String(req.params.id)));
  if (!server.archive && !game?.archive) {
    throw new BadRequestError('This server has no archive to install');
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

  const row = await persistStatus(id, {
    isInstalled: input.isInstalled,
    installStatus: input.installStatus ?? (input.isInstalled ? 'idle' : 'failed'),
  });

  if (req.agent) await markAgentOnline(req.agent.id);

  return ServerResource.make(row);
}

export async function updateRunStatus(req: Request) {
  const id = parseServerId(String(req.params.id));
  const input = req.body as RunStatusInput;

  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Server not found');
  assertAgentOwnsServer(existing, req.agent);

  const row = await persistStatus(id, {
    status: input.status,
    currentPlayers: input.currentPlayers ?? existing.currentPlayers,
    ...(input.maxPlayers !== undefined ? { maxPlayers: input.maxPlayers } : {}),
    ...(input.pid !== undefined ? { pid: input.pid } : {}),
    // A stopped server never keeps a stale PID.
    ...(input.status === 'stopped' ? { pid: null } : {}),
    // A running server must be installed; reconcile a lost install report.
    ...(input.status === 'running' ? { isInstalled: true, installStatus: 'idle' } : {}),
  });

  if (req.agent) await markAgentOnline(req.agent.id);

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
  if (input.status !== undefined) updates.status = input.status;
  if (input.status === 'stopped') updates.pid = null;
  if (input.status === 'running') {
    updates.isInstalled = true;
    updates.installStatus = 'idle';
  }

  const row = await persistStatus(id, updates);
  if (req.agent) await markAgentOnline(req.agent.id);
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
  const running = gameServers.find((s) => s.status === 'running' && onlineAgent(s));
  if (running?.agentId) {
    const agent = agentById.get(running.agentId);
    const port = running.serverPort ?? game.queryPort;
    if (agent && port) {
      broadcast({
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

  // 2. Starting: wait if recent, reset if stuck.
  const starting = gameServers.find((s) => s.status === 'starting');
  if (starting) {
    if (!onlineAgent(starting)) {
      // The agent died while starting; fail over to another host.
      const failed = await persistStatus(starting.id, { status: 'stopped' });
      const idx = gameServers.indexOf(starting);
      if (idx !== -1) gameServers[idx] = failed;
    } else {
      const age = Date.now() - new Date(starting.updatedAt).getTime();
      if (age < env.SERVER_STARTING_TIMEOUT_MS) {
        res.status(202);
        return { message: 'Server is starting; wait for the ready event.', gameId, serverId: starting.id };
      }
      const reset = await persistStatus(starting.id, { status: 'stopped', pid: null });
      // Replace the in-memory row so the later priority steps see the new state.
      const idx = gameServers.indexOf(starting);
      if (idx !== -1) gameServers[idx] = reset;
    }
  }

  // 3. Installed and stopped: start it.
  const installedStopped = gameServers.find(
    (s) => s.isInstalled && s.status === 'stopped' && onlineAgent(s),
  );
  if (installedStopped?.agentId) {
    const agent = agentById.get(installedStopped.agentId);
    if (!agent) throw new BadRequestError('The assigned agent is no longer available');
    const row = await persistStatus(installedStopped.id, { status: 'starting' });
    const payload = await buildAgentPayload(row, game, 'start');
    void triggerAgentAction(
      agent,
      `/game-servers/${installedStopped.id}/start`,
      payload,
      {
        serverId: installedStopped.id,
        operation: 'start',
        previousStatus: installedStopped.status,
        previousIsInstalled: installedStopped.isInstalled,
      },
    ).catch(() => {});
    res.status(202);
    return { message: 'Server start triggered.', gameId, serverId: installedStopped.id };
  }

  // 4. Installing: make sure it auto-starts, then wait. If the agent died
  // mid-install, fail the install so step 5 can try another host.
  const installing = gameServers.find((s) => s.installStatus === 'installing');
  if (installing) {
    if (!onlineAgent(installing)) {
      const failed = await persistStatus(installing.id, { installStatus: 'failed' });
      const idx = gameServers.indexOf(installing);
      if (idx !== -1) gameServers[idx] = failed;
    } else {
      if (!installing.autoStart) {
        await persistStatus(installing.id, { autoStart: true });
      }
      res.status(202);
      return { message: 'Server is installing; wait for the ready event.', gameId, serverId: installing.id };
    }
  }

  // 5. Auto-install on the least-loaded online agent. Consider every online
  // agent, not just those already linked to this game's servers.
  if (!game.archive) throw new BadRequestError('This game has no archive to install');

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
    .slice()
    .sort((a, b) => (loadByAgent.get(a.id) ?? 0) - (loadByAgent.get(b.id) ?? 0))[0];

  if (agent) {
    // Never reuse a server that is already running or starting elsewhere.
    let target = gameServers.find(
      (s) => s.agentId === agent.id && s.status !== 'running' && s.status !== 'starting',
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
      }
    } else {
      await db
        .update(servers)
        .set({
          autoStart: true,
          installStatus: 'installing',
          ...(target.archive ? {} : { archive: game.archive }),
        })
        .where(eq(servers.id, target.id));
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
