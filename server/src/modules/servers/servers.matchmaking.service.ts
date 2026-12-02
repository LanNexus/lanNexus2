import type { Request } from 'express';
import { isIP } from 'node:net';
import { and, asc, eq, sql } from 'drizzle-orm';
import { games as gamedigGames } from 'gamedig';
import { db } from '@/db/client';
import { agents, games, servers } from '@/db/schema';
import { env } from '@/config';
import { assertGameVisible } from '@/modules/games/games.access';
import { queryGameServer, type NormalizedStatus } from '@/modules/query/gamedig.service';
import { isPrivateAddress } from '@/modules/repos/importer/remote-fetch';
import { resolveGamedigType, resolveQueryPort } from '@/modules/servers/servers.service';
import { BadGatewayError, BadRequestError, ConflictError, NotFoundError, ServiceUnavailableError } from '@/shared/errors';
import { like } from '@/shared/utils/like';
import { buildMeta, parsePagination } from '@/shared/utils/pagination';
import { MatchmakingServerResource } from '@/modules/servers/servers.matchmaking.resource';
import { matchmakingConnectionSchema, type MatchmakingListQuery } from '@/modules/servers/servers.matchmaking.validation';
import { requestAgentJoinLink } from '@/ws/agent-commands';

type Viewer = Pick<Request, 'user' | 'sessionKind'>;
const probes = new Set<number>();

function visibleGame(viewer: Viewer, gameId: string) {
  const game = db.select().from(games).where(eq(games.id, gameId)).get();
  assertGameVisible(viewer, game);
  return game!;
}

function selectedServer(viewer: Viewer, gameId: string, serverId: number) {
  const game = visibleGame(viewer, gameId);
  const row = db.select({ server: servers, agent: agents }).from(servers)
    .leftJoin(agents, eq(servers.agentId, agents.id))
    .where(and(eq(servers.id, serverId), eq(servers.gameId, gameId))).get();
  if (!row) throw new NotFoundError('Server not found');
  return { ...row, game };
}

type Selection = ReturnType<typeof selectedServer>;

function validPort(port: number | null): port is number {
  return port !== null && Number.isInteger(port) && port > 0 && port <= 65535;
}

function joinLinkScript(server: Selection['server']) {
  return server.query && /^\s*return serverJoinLinkResult\(/m.test(server.query) ? server.query : null;
}

function serverAddress(selection: Selection) {
  const ip = selection.agent?.ip;
  const { serverPort } = selection.server;
  if (!ip || !isIP(ip) || !validPort(serverPort)) {
    throw new BadRequestError('Server connection is missing an address');
  }
  return { ip, serverPort };
}

function endpoint(selection: Selection) {
  const { server, agent, game } = selection;
  const type = resolveGamedigType(server, game);
  const queryPort = resolveQueryPort(server, game);
  const ip = agent?.ip;
  if (!ip || !isIP(ip) || !validPort(server.serverPort) || !validPort(queryPort)
    || !type || type.startsWith('protocol-') || !Object.hasOwn(gamedigGames, type)) {
    throw new BadRequestError('Server connection is not configured for verified joining');
  }
  if (env.GAMEDIG_SSRF_DENY_PRIVATE && isPrivateAddress(ip)) {
    throw new BadRequestError('Server address is blocked by the query policy');
  }
  return { type, queryPort, ip, serverPort: server.serverPort };
}

function assertRunning(selection: Selection) {
  if (selection.server.status !== 'running' || !selection.agent || selection.agent.status !== 'online') {
    throw new ConflictError('Server is not running on an online assigned agent');
  }
}

function snapshot(selection: Selection) {
  return JSON.stringify([
    selection.server.gameId, selection.server.agentId, selection.server.status, selection.server.pid,
    selection.agent?.id, selection.agent?.ip, selection.agent?.status,
    resolveGamedigType(selection.server, selection.game), resolveQueryPort(selection.server, selection.game),
    selection.server.serverPort, selection.game.status,
  ]);
}

export function listGameServers(viewer: Viewer, gameId: string, query: MatchmakingListQuery) {
  const game = visibleGame(viewer, gameId);
  const { page, perPage, offset } = parsePagination(query);
  const conditions = [eq(servers.gameId, gameId)];
  if (query.status) conditions.push(eq(servers.status, query.status));
  if (query.search) conditions.push(like(servers.name, query.search));
  const where = and(...conditions);
  const rows = db.select({ server: servers, agent: agents }).from(servers)
    .leftJoin(agents, eq(servers.agentId, agents.id)).where(where)
    .orderBy(asc(servers.id)).limit(perPage).offset(offset).all();
  const total = db.select({ total: sql<number>`count(*)` }).from(servers).where(where).get()?.total ?? 0;
  return {
    items: rows.map(({ server, agent }) => {
      let canAttemptJoin = false;
      const requiresJoinLink = Boolean(joinLinkScript(server));
      try {
        assertRunning({ server, agent, game });
        if (requiresJoinLink) serverAddress({ server, agent, game });
        else endpoint({ server, agent, game });
        canAttemptJoin = true;
      } catch (error) {
        if (!(error instanceof BadRequestError || error instanceof ConflictError)) throw error;
      }
      return MatchmakingServerResource.make({
        serverId: server.id, gameId: server.gameId, name: server.name,
        status: server.status, installStatus: server.installStatus,
        agentStatus: agent?.status ?? null,
        ipAddress: agent && isIP(agent.ip) ? agent.ip : null,
        serverPort: agent && validPort(server.serverPort) ? server.serverPort : null,
        currentPlayers: server.currentPlayers, maxPlayers: server.maxPlayers, canAttemptJoin, requiresJoinLink,
      });
    }),
    meta: buildMeta(Number(total), page, perPage),
  };
}

export async function verifyGameServerConnection(viewer: Viewer, gameId: string, serverId: number) {
  const selection = selectedServer(viewer, gameId, serverId);
  assertRunning(selection);
  const script = joinLinkScript(selection.server);
  if (probes.has(serverId) || probes.size >= 4) {
    throw new ServiceUnavailableError('Server verification is busy; retry in one second');
  }
  const before = snapshot(selection);
  probes.add(serverId);
  try {
    if (script) {
      const target = serverAddress(selection);
      const joinLink = await requestAgentJoinLink(selection.agent!.id, serverId, script);
      const after = selectedServer(viewer, gameId, serverId);
      if (before !== snapshot(after) || script !== joinLinkScript(after.server)) {
        throw new ConflictError('Server changed during connection verification');
      }
      if (!joinLink) throw new BadGatewayError('The host agent could not resolve a join link');
      const result = matchmakingConnectionSchema.safeParse({
        gameId, serverId, ipAddress: target.ip, serverPort: target.serverPort,
        connect: `${isIP(target.ip) === 6 ? `[${target.ip}]` : target.ip}:${target.serverPort}`,
        joinLink, currentPlayers: after.server.currentPlayers ?? 0, maxPlayers: after.server.maxPlayers ?? 0,
        queriedAt: new Date().toISOString(), verified: true,
      });
      if (!result.success) throw new BadGatewayError('Server connection response was invalid');
      return result.data;
    }
    const target = endpoint(selection);
    let status: NormalizedStatus | undefined;
    let queryError: unknown;
    try {
      status = await queryGameServer({
        type: target.type, host: target.ip, port: target.queryPort,
        socketTimeout: 1000, attemptTimeout: 2500, maxRetries: 0,
      }, { fresh: true });
    } catch (error) {
      queryError = error;
    }
    const after = selectedServer(viewer, gameId, serverId);
    if (before !== snapshot(after)) throw new ConflictError('Server changed during connection verification');
    if (queryError instanceof BadRequestError) throw new BadRequestError('Server query configuration is invalid or blocked by policy');
    if (queryError || !status || !status.online || status.cached) throw new BadGatewayError('Server health verification failed');
    const result = matchmakingConnectionSchema.safeParse({
      gameId, serverId, ipAddress: target.ip, serverPort: target.serverPort,
      connect: `${isIP(target.ip) === 6 ? `[${target.ip}]` : target.ip}:${target.serverPort}`,
      currentPlayers: status.playerCount, maxPlayers: status.maxPlayers,
      queriedAt: status.queriedAt, verified: true,
    });
    if (!result.success) throw new BadGatewayError('Server health verification failed');
    return result.data;
  } finally {
    probes.delete(serverId);
  }
}
