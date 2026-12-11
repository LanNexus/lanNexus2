import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { env } from '@/config';
import { db } from '../../db/client';
import { agentLogs, agents, games, libraryFiles, serverConfigs, serverLibraryFiles, serverReadiness, servers, type Agent } from '../../db/schema';
import { BadRequestError, ConflictError, NotFoundError } from '../../shared/errors';
import { ROLES } from '@/shared/permissions';
import { parsePagination, buildMeta } from '../../shared/utils/pagination';
import { like } from '../../shared/utils/like';
import { broadcast } from '../../ws';
import { cleanupUnusedUploads } from '@/shared/utils/upload-cleanup';
import { canonicalizeLibraryFileConfigValues, resolveServerConfigFields, validateServerConfigValues } from '@/modules/servers/servers.config';
import { cloneServer as cloneServerRecord } from '@/modules/servers/servers.clone';
import { withTransferCancellation } from '@/shared/utils/transfer-cancellation';
import { hasPendingServerMaintenance } from '@/modules/servers/servers.lifecycle';
import { forgetReadiness } from '@/modules/servers/servers.readiness';
import { AgentLogResource } from '@/modules/agents/agents.resource';
import {
  UPLOAD_SERVER_ARCHIVE_BASE_URL,
  UPLOAD_SERVER_CONFIG_BASE_URL,
} from '../../middleware/upload';
import { ServerResource, ServerConfigResource } from './servers.resource';
import { parseServerId } from './parse-id';
import { resolveGamedigType, resolveQueryPort } from './servers.service';
import { assertServerPortsAvailable } from './servers.ports';
import { commitIngestion, getIngestionSignal } from '@/middleware/ingestion';
import { queryGameServer } from '../query/gamedig.service';
import { GameStatusResource } from '../query/query.resource';
import type {
  CreateServerInput,
  UpdateServerInput,
  UpdateServerConfigInput,
  ListServersQuery,
  ServerStatusQuery,
  UploadConfigInput,
} from './servers.validation';

function agentSummary(agent: Agent | undefined) {
  if (!agent) return null;
  const { id, name, ip, status, apiPort } = agent;
  return { id, name, ip, status, apiPort };
}

export async function convertServer(req: Request, res: Response) {
  const id = parseServerId(String(req.params.id));
  const [server] = await db.update(servers).set({
    sourceRepoId: null,
    sourceServerId: null,
    sourceRepoGeneration: null,
    sourceRevision: null,
    sourceRevisionDigest: null,
  }).where(eq(servers.id, id)).returning();
  if (!server) throw new NotFoundError('Server not found');
  const [game] = await db.select({ name: games.name }).from(games).where(eq(games.id, server.gameId)).limit(1);
  const [agent] = server.agentId
    ? await db.select().from(agents).where(eq(agents.id, server.agentId)).limit(1)
    : [undefined];
  const resource = ServerResource.make({ ...server, gameName: game?.name, agentName: agent?.name,
    agentIp: agent?.ip, agentStatus: agent?.status });
  broadcast({ type: 'server:updated', payload: resource as never });
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(200);
  return resource;
}

/** Stream a file through SHA-256 without buffering it (archives can be huge). */
async function sha256File(path: string, signal?: AbortSignal): Promise<string> {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(path, { signal });
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Verify a ZIP file by its magic bytes (local header or empty-archive EOCD). */
function assertZipFile(path: string): void {
  const fd = fs.openSync(path, 'r');
  const header = Buffer.alloc(4);
  fs.readSync(fd, header, 0, 4, 0);
  fs.closeSync(fd);
  const isLocalHeader =
    header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
  const isEmptyArchive =
    header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x05 && header[3] === 0x06;
  if (!isLocalHeader && !isEmptyArchive) {
    throw new BadRequestError('Invalid file: not a valid ZIP archive');
  }
}

/** Remove a file, ignoring a missing path. */
function unlinkQuiet(path: string | null): void {
  if (!path) return;
  try { fs.unlinkSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`Failed to remove upload: ${path}`, error);
    }
  }
}



export async function listServers(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'private, no-store');
  const query = req.query as unknown as ListServersQuery;
  const { page, perPage, offset } = parsePagination(query);

  const conditions = [];
  if (query.search) conditions.push(like(servers.name, query.search));
  if (query.gameId) conditions.push(eq(servers.gameId, query.gameId));
  if (query.agentId) conditions.push(eq(servers.agentId, query.agentId));
  if (query.status) conditions.push(eq(servers.status, query.status));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, countResult] = await Promise.all([
    db
      .select({
        server: servers,
        gameName: games.name,
        agentName: agents.name,
        agentIp: agents.ip,
        agentStatus: agents.status,
      })
      .from(servers)
      .leftJoin(games, eq(servers.gameId, games.id))
      .leftJoin(agents, eq(servers.agentId, agents.id))
      .where(where)
      .orderBy(desc(servers.createdAt), desc(servers.id))
      .limit(perPage)
      .offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(servers).where(where),
  ]);

  const total = Number(countResult[0]?.total ?? 0);

  return {
    items: rows.map((row) =>
      ServerResource.forViewer({
        ...row.server,
        gameName: row.gameName,
        agentName: row.agentName,
        agentIp: row.agentIp,
        agentStatus: row.agentStatus,
      }, req.user?.role),
    ),
    meta: buildMeta(total, page, perPage),
  };
}

export async function getServer(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'private, no-store');
  const id = parseServerId(String(req.params.id));
  const [row] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!row) throw new NotFoundError('Server not found');

  const [game] = await db.select().from(games).where(eq(games.id, row.gameId)).limit(1);
  const [agent] = row.agentId
    ? await db.select().from(agents).where(eq(agents.id, row.agentId)).limit(1)
    : [undefined];
  const configs = await db
    .select()
    .from(serverConfigs)
    .where(eq(serverConfigs.serverId, id))
    .orderBy(desc(serverConfigs.createdAt), desc(serverConfigs.id));

  return {
    ...ServerResource.forViewer(row, req.user?.role),
    game: game ? {
      id: game.id, name: game.name, icon: game.icon, gamedigType: game.gamedigType, queryPort: game.queryPort,
    } : null,
    agent: agentSummary(agent),
    configs: ServerConfigResource.collection(configs),
  };
}

export async function createServer(req: Request) {
  const input = req.body as CreateServerInput;
  if (input.agentId == null && input.status !== undefined && input.status !== 'stopped') {
    throw new BadRequestError('An unassigned server cannot be running or transitioning');
  }
  const fields = resolveServerConfigFields(input.serverConfigFields, input.serverConfig);
  const serverConfig = canonicalizeLibraryFileConfigValues(
    input.serverConfig, fields, undefined, new Set(), env.API_PREFIX, env.APP_URL,
  );
  validateServerConfigValues(serverConfig, fields);

  const [game] = await db.select().from(games).where(eq(games.id, input.gameId)).limit(1);
  if (!game) throw new NotFoundError('Game not found');

  if (input.agentId) {
    const [agent] = await db.select().from(agents).where(eq(agents.id, input.agentId)).limit(1);
    if (!agent) throw new NotFoundError('Agent not found');
  }

  // A blank name is derived from the game and follows later game renames.
  const trimmedName = input.name?.trim();
  const nameAuto = !trimmedName;

  const row = db.transaction((tx) => {
    const currentGame = tx.select().from(games).where(eq(games.id, input.gameId)).get();
    if (!currentGame) throw new NotFoundError('Game not found');
    assertServerPortsAvailable(tx, {
      gameId: input.gameId, agentId: input.agentId ?? null,
      serverPort: input.serverPort ?? null, queryPort: input.queryPort ?? null,
    }, currentGame.queryPort);
    return tx.insert(servers)
      .values({
        name: trimmedName || `${game.name} Server`,
        description: input.description ?? null,
        nameAuto,
        gameId: input.gameId,
        agentId: input.agentId ?? null,
        archive: input.archive ?? null,
        archiveChecksum: input.archiveChecksum ?? null,
        executable: input.executable ?? null,
        steamAppId: input.steamAppId ?? null,
        gamedigType: input.gamedigType ?? null,
        queryPort: input.queryPort ?? null,
        serverPort: input.serverPort ?? null,
        maxPlayers: input.maxPlayers ?? null,
        serverConfig: serverConfig ?? null,
        serverConfigFields: input.serverConfigFields ?? null,
        status: input.status ?? 'stopped',
        installStatus: input.installStatus ?? 'idle',
        isInstalled: input.isInstalled ?? false,
        pid: input.pid ?? null,
        currentPlayers: input.currentPlayers ?? null,
        autoStart: input.autoStart ?? false,
        install: input.install ?? null,
        uninstall: input.uninstall ?? null,
        play: input.play ?? null,
        stop: input.stop ?? null,
        query: input.query ?? null,
        installBlockly: input.installBlockly ?? null,
        uninstallBlockly: input.uninstallBlockly ?? null,
        playBlockly: input.playBlockly ?? null,
        stopBlockly: input.stopBlockly ?? null,
        queryBlockly: input.queryBlockly ?? null,
      })
      .returning().get()!;
  });
  const resource = ServerResource.make(row);
  broadcast({ type: 'server:created', payload: resource as never });
  return resource;
}

export async function cloneServer(req: Request, res: Response) {
  const id = parseServerId(String(req.params.id));
  const copy = await withTransferCancellation(req, res, (signal) => cloneServerRecord(id, signal));
  const resource = ServerResource.make(copy);
  broadcast({ type: 'server:created', payload: resource as never });
  return resource;
}

export async function listServerLogs(req: Request, res: Response) {
  const id = parseServerId(String(req.params.id));
  res.setHeader('Cache-Control', 'private, no-store');

  const rows = db.transaction((tx) => {
    const server = tx.select({ agentId: servers.agentId }).from(servers).where(eq(servers.id, id)).get();
    if (!server) throw new NotFoundError('Server not found');
    if (server.agentId === null) return [];

    // The agent labels worker output and lifecycle messages before forwarding them.
    return tx.select().from(agentLogs).where(and(
      eq(agentLogs.agentId, server.agentId),
      or(
        sql`instr(${agentLogs.message}, ${`[server=${id} job=`}) = 1`,
        sql`instr(${agentLogs.message}, ${`[server=${id}]`}) = 1`,
      ),
    )).orderBy(desc(agentLogs.id)).limit(100).all();
  });
  return { items: AgentLogResource.collection(rows) };
}

export async function updateServer(req: Request) {
  const id = parseServerId(String(req.params.id));
  const input = req.body as UpdateServerInput;

  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Server not found');

  const nextGameId = input.gameId ?? existing.gameId;
  const nextAgentId = input.agentId !== undefined ? input.agentId : existing.agentId;

  const [game] = await db.select().from(games).where(eq(games.id, nextGameId)).limit(1);
  if (!game) throw new NotFoundError('Game not found');

  if (nextAgentId) {
    const [agent] = await db.select().from(agents).where(eq(agents.id, nextAgentId)).limit(1);
    if (!agent) throw new NotFoundError('Agent not found');
  }

  const { name: inputName, ...rest } = input;
  const updates: Partial<typeof servers.$inferInsert> = { ...rest };

  if (inputName !== undefined) {
    const trimmed = inputName.trim();
    // A blank name re-derives from the (possibly new) game.
    updates.name = trimmed || `${game.name} Server`;
    updates.nameAuto = !trimmed;
  } else if (nextGameId !== existing.gameId && existing.nameAuto) {
    // Changing the game renames an auto-named server.
    updates.name = `${game.name} Server`;
  }

  // Replacing an archive without a new checksum invalidates the old one.
  if (
    input.archive !== undefined &&
    input.archive !== existing.archive &&
    input.archiveChecksum === undefined
  ) {
    updates.archiveChecksum = null;
  }

  const result = db.transaction((tx) => {
    const current = tx.select().from(servers).where(eq(servers.id, id)).get();
    if (!current) throw new NotFoundError('Server not found');
    if (input.agentId !== undefined && current.agentId !== existing.agentId) {
      throw new ConflictError('The assigned agent changed; reload and try again');
    }
    if (input.agentId !== undefined || input.gameId !== undefined || input.serverPort !== undefined || input.queryPort !== undefined) {
      const targetGameId = input.gameId ?? current.gameId;
      const targetGame = tx.select().from(games).where(eq(games.id, targetGameId)).get();
      if (!targetGame) throw new NotFoundError('Game not found');
      assertServerPortsAvailable(tx, {
        id, gameId: targetGameId,
        agentId: input.agentId !== undefined ? input.agentId : current.agentId,
        serverPort: input.serverPort ?? current.serverPort,
        queryPort: input.queryPort ?? current.queryPort,
      }, targetGame.queryPort);
    }
    if (input.serverConfig !== undefined) {
      const fields = resolveServerConfigFields(
        input.serverConfigFields !== undefined ? input.serverConfigFields : current.serverConfigFields,
        current.serverConfig,
      );
      const linkedFiles = tx.select({ id: libraryFiles.id }).from(serverLibraryFiles)
        .innerJoin(libraryFiles, eq(libraryFiles.id, serverLibraryFiles.libraryFileId))
        .where(req.user?.role === ROLES.ADMIN
          ? eq(serverLibraryFiles.serverId, id)
          : and(eq(serverLibraryFiles.serverId, id), eq(libraryFiles.notForDistribution, false)))
        .all();
      const serverConfig = canonicalizeLibraryFileConfigValues(
        input.serverConfig, fields, current.serverConfig,
        new Set(linkedFiles.map(file => file.id)), env.API_PREFIX, env.APP_URL,
      );
      validateServerConfigValues(serverConfig, fields, current.serverConfig);
      updates.serverConfig = serverConfig;
    }
    const reassigned = input.agentId !== undefined && input.agentId !== current.agentId;
    const agent = reassigned && nextAgentId != null
      ? tx.select().from(agents).where(eq(agents.id, nextAgentId)).get()
      : undefined;
    if (reassigned) {
      const pendingReadiness = tx.select({ id: serverReadiness.serverId }).from(serverReadiness)
        .where(eq(serverReadiness.serverId, id)).get();
      if (current.status !== 'stopped' || current.pid !== null || current.installStatus === 'installing' ||
          hasPendingServerMaintenance(id) || pendingReadiness) {
        throw new ConflictError('Stop the server and wait for any maintenance to finish before changing its agent');
      }
      // An installation belongs to its agent. Reassignment never moves or removes those files.
      updates.status = 'stopped';
      updates.installStatus = 'idle';
      updates.isInstalled = false;
      updates.pid = null;
      updates.currentPlayers = null;
      if (nextAgentId != null && !agent) throw new NotFoundError('Agent not found');
    }
    if ((updates.agentId !== undefined ? updates.agentId : current.agentId) == null &&
        (updates.status ?? current.status) !== 'stopped') {
      throw new BadRequestError('An unassigned server cannot be running or transitioning');
    }
    const row = tx.update(servers).set(updates).where(eq(servers.id, id)).returning().get()!;
    return { row, reassigned, agent: agentSummary(agent) };
  });

  // Clean up the old archive only after the row no longer references it.
  if (input.archive !== undefined && existing.archive && existing.archive !== input.archive) {
    cleanupUnusedUploads([existing.archive]);
  }

  const { row, reassigned, agent } = result;
  if (reassigned) forgetReadiness(id);
  const resource = reassigned
    ? { ...ServerResource.make({ ...row, agentName: agent?.name, agentIp: agent?.ip, agentStatus: agent?.status }), agent }
    : ServerResource.make(row);
  broadcast({ type: 'server:updated', payload: resource as never });
  return resource;
}

export async function updateServerConfig(req: Request) {
  const id = parseServerId(String(req.params.id));
  const { serverConfig } = req.body as UpdateServerConfigInput;
  const row = db.transaction((tx) => {
    const existing = tx.select().from(servers).where(eq(servers.id, id)).get();
    if (!existing) throw new NotFoundError('Server not found');
    const fields = resolveServerConfigFields(existing.serverConfigFields, existing.serverConfig);
    const updates = fields.filter(({ key }) => Object.hasOwn(serverConfig, key))
      .map(({ key }) => [key, serverConfig[key]] as const);
    const config = { ...existing.serverConfig, ...Object.fromEntries(updates) };
    const linkedFiles = tx.select({ id: libraryFiles.id }).from(serverLibraryFiles)
      .innerJoin(libraryFiles, eq(libraryFiles.id, serverLibraryFiles.libraryFileId))
      .where(req.user?.role === ROLES.ADMIN
        ? eq(serverLibraryFiles.serverId, id)
        : and(eq(serverLibraryFiles.serverId, id), eq(libraryFiles.notForDistribution, false)))
      .all();
    const canonicalConfig = canonicalizeLibraryFileConfigValues(
      config, fields, existing.serverConfig,
      new Set(linkedFiles.map(file => file.id)), env.API_PREFIX, env.APP_URL,
    )!;
    validateServerConfigValues(canonicalConfig, fields, existing.serverConfig);
    return tx.update(servers).set({ serverConfig: canonicalConfig }).where(eq(servers.id, id)).returning().get()!;
  });

  broadcast({ type: 'server:updated', payload: ServerResource.make(row) as never });
  return ServerResource.forViewer(row, req.user?.role);
}

export async function deleteServer(req: Request) {
  const id = parseServerId(String(req.params.id));
  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Server not found');

  // Capture files before the cascade removes their rows.
  const configs = await db.select().from(serverConfigs).where(eq(serverConfigs.serverId, id));
  const archive = existing.archive;

  await db.delete(servers).where(eq(servers.id, id));
  broadcast({ type: 'server:deleted', payload: { id } });

  cleanupUnusedUploads([archive, ...configs.map((config) => config.url)]);
}

export async function uploadServerArchive(req: Request, res: Response) {
  const id = parseServerId(String(req.params.id));
  const file = req.file;
  if (!file) throw new BadRequestError('No archive file uploaded');

  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) {
    unlinkQuiet(file.path);
    throw new NotFoundError('Server not found');
  }

  try {
    assertZipFile(file.path);
  } catch (err) {
    unlinkQuiet(file.path);
    throw err;
  }

  const checksum = await sha256File(file.path, getIngestionSignal(req));
  getIngestionSignal(req)?.throwIfAborted();
  const url = `${UPLOAD_SERVER_ARCHIVE_BASE_URL}/${file.filename}`;

  // Persist the new archive first so a failure does not leave a dangling reference.
  try {
    await db.update(servers).set({ archive: url, archiveChecksum: checksum }).where(eq(servers.id, id));
    commitIngestion(req);
  } catch (err) {
    unlinkQuiet(file.path);
    throw err;
  }

  // Now the row points at the new file; drop the previous one.
  if (existing.archive && existing.archive !== url) {
    cleanupUnusedUploads([existing.archive]);
  }

  const [row] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  const resource = ServerResource.make(row!);
  res.status(201);
  broadcast({ type: 'server:updated', payload: resource as never });
  return resource;
}

export async function removeServerArchive(req: Request, res: Response) {
  const id = parseServerId(String(req.params.id));
  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Server not found');

  await db.update(servers).set({ archive: null, archiveChecksum: null }).where(eq(servers.id, id));

  if (existing.archive) {
    cleanupUnusedUploads([existing.archive]);
  }

  const [row] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  const resource = ServerResource.make(row!);
  // Override the DELETE default (204, empty body) so the client gets the row.
  res.status(200);
  broadcast({ type: 'server:updated', payload: resource as never });
  return resource;
}

export async function listServerConfigs(req: Request) {
  const id = parseServerId(String(req.params.id));
  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Server not found');

  const rows = await db
    .select()
    .from(serverConfigs)
    .where(eq(serverConfigs.serverId, id))
    .orderBy(desc(serverConfigs.createdAt), desc(serverConfigs.id));

  return ServerConfigResource.collection(rows);
}

export async function uploadServerConfig(req: Request, res: Response) {
  const id = parseServerId(String(req.params.id));
  const file = req.file;
  if (!file) throw new BadRequestError('No config file uploaded');

  const [existing] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!existing) {
    unlinkQuiet(file.path);
    throw new NotFoundError('Server not found');
  }

  const input = req.body as UploadConfigInput;
  // Multipart filenames are attacker-controlled; cap them for DB storage.
  const filename = file.originalname.slice(0, 255);
  const name = input.name?.trim() || filename;

  const [row] = await db
    .insert(serverConfigs)
    .values({
      serverId: id,
      name: name.slice(0, 255),
      description: input.description?.trim() || null,
      filename,
      path: file.path,
      url: `${UPLOAD_SERVER_CONFIG_BASE_URL}/${file.filename}`,
      size: file.size,
    })
    .returning();

  res.status(201);
  return ServerConfigResource.make(row!);
}

export async function deleteServerConfig(req: Request) {
  const id = parseServerId(String(req.params.id));
  const configId = parseServerId(String(req.params.configId));

  const [config] = await db
    .select()
    .from(serverConfigs)
    .where(and(eq(serverConfigs.id, configId), eq(serverConfigs.serverId, id)))
    .limit(1);
  if (!config) throw new NotFoundError('Config not found');

  await db.delete(serverConfigs).where(eq(serverConfigs.id, configId));
  cleanupUnusedUploads([config.url]);
}

export async function getServerLiveStatus(req: Request) {
  const id = parseServerId(String(req.params.id));
  const query = req.query as unknown as ServerStatusQuery;

  const [row] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!row) throw new NotFoundError('Server not found');

  const [game] = await db.select().from(games).where(eq(games.id, row.gameId)).limit(1);
  const [agent] = row.agentId
    ? await db.select().from(agents).where(eq(agents.id, row.agentId)).limit(1)
    : [undefined];

  const type = resolveGamedigType(row, game);
  if (!type) throw new BadRequestError('This server has no gamedig type configured');

  const host = query.host ?? agent?.ip;
  if (!host) throw new BadRequestError('This server has no host to query');

  const status = await queryGameServer({
    type,
    host,
    port: query.port ?? resolveQueryPort(row, game) ?? undefined,
    socketTimeout: query.socketTimeout,
    attemptTimeout: query.attemptTimeout,
    maxRetries: query.maxRetries,
  });

  return GameStatusResource.make(status);
}
