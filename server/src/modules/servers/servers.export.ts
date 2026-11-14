import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import { z } from 'zod';
import { serverConfigFieldsSchema, serverConfigSchema } from '@/modules/servers/servers.config';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client';
import { agents, games, serverConfigs, servers, type Game, type Server, type ServerConfig } from '../../db/schema';
import { BadRequestError, NotFoundError, ValidationError } from '../../shared/errors';
import {
  SERVER_ARCHIVE_UPLOAD_DIR,
  SERVER_CONFIG_UPLOAD_DIR,
  UPLOAD_SERVER_ARCHIVE_BASE_URL,
  UPLOAD_SERVER_CONFIG_BASE_URL,
  serverArchiveUrlToPath,
  serverConfigUrlToPath,
} from '../../middleware/upload';

const MAX_ENTRY_BYTES = 15 * 1024 * 1024 * 1024; // 15 GB per entry
const MAX_TOTAL_BYTES = 15 * 1024 * 1024 * 1024; // 15 GB aggregate
const MAX_ENTRIES = 1000;
// The manifest is metadata, not content; keep it small so a malicious archive
// cannot force a large allocation before parsing.
const MANIFEST_MAX_BYTES = 1_000_000;

export interface ServerExport {
  buffer: Buffer;
  filename: string;
}

/** True for an entry name that stays inside the intended directory. */
function safeEntryName(name: string): boolean {
  if (name.includes('..')) return false;
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return false;
  return true;
}

/**
 * Export a server as a ZIP containing game-server.json plus the archive and
 * config files. Mirrors the game export pattern.
 */
export function exportServer(
  server: Server,
  game: { id: string; name: string } | undefined,
  configs: ServerConfig[],
): ServerExport {
  const zip = new AdmZip();

  const archiveFilename = server.archive
    ? `archive/server-archive${path.extname(server.archive)}`
    : null;

  const manifest: Record<string, unknown> = {
    ...server,
    game_name: game?.name ?? null,
    archive_filename: archiveFilename,
    configs: configs.map((config) => ({
      name: config.name,
      description: config.description,
      filename: config.filename,
      size: config.size,
    })),
  };
  zip.addFile('game-server.json', Buffer.from(JSON.stringify(manifest, null, 2)));

  if (server.archive && archiveFilename) {
    const filePath = serverArchiveUrlToPath(server.archive);
    if (filePath && fs.existsSync(filePath)) {
      zip.addFile(archiveFilename, fs.readFileSync(filePath));
    }
  }

  for (const config of configs) {
    const filePath = serverConfigUrlToPath(config.url);
    if (filePath && fs.existsSync(filePath)) {
      zip.addFile(`configs/${path.basename(config.filename)}`, fs.readFileSync(filePath));
    }
  }

  const safeName = server.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  return { buffer: zip.toBuffer(), filename: `${safeName}-${server.id}.zip` };
}

export const serverManifestSchema = z
  .object({
    name: z.string().min(1).max(255),
    nameAuto: z.boolean().optional(),
    // Optional so a manifest that only carries game_name can still be imported.
    gameId: z.string().max(64).optional(),
    agentId: z.coerce.number().int().positive().nullable().optional(),
    archiveChecksum: z.string().max(128).nullable().optional(),
    executable: z.string().max(255).nullable().optional(),
    gamedigType: z.string().max(64).nullable().optional(),
    queryPort: z.coerce.number().int().min(1).max(65535).nullable().optional(),
    serverPort: z.coerce.number().int().min(1).max(65535).nullable().optional(),
    maxPlayers: z.coerce.number().int().positive().nullable().optional(),
    serverConfig: serverConfigSchema.nullable().optional(),
    serverConfigFields: serverConfigFieldsSchema.nullable().optional(),
    autoStart: z.boolean().optional(),
    install: z.string().max(100_000).nullable().optional(),
    uninstall: z.string().max(100_000).nullable().optional(),
    play: z.string().max(100_000).nullable().optional(),
    stop: z.string().max(100_000).nullable().optional(),
    query: z.string().max(100_000).nullable().optional(),
    installBlockly: z.record(z.unknown()).nullable().optional(),
    uninstallBlockly: z.record(z.unknown()).nullable().optional(),
    playBlockly: z.record(z.unknown()).nullable().optional(),
    stopBlockly: z.record(z.unknown()).nullable().optional(),
    queryBlockly: z.record(z.unknown()).nullable().optional(),
    game_name: z.string().max(255).nullable().optional(),
    archive_filename: z.string().max(255).nullable().optional(),
    configs: z
      .array(
        z.object({
          name: z.string().min(1).max(255),
          description: z.string().max(2000).nullable().optional(),
          filename: z.string().min(1).max(255),
          size: z.number().int().nonnegative().nullable().optional(),
        }),
      )
      .optional(),
  })
  .passthrough();

export interface ImportServerOptions {
  /** Provenance recorded on the imported row. */
  sourceRepoId?: number;
  sourceServerId?: string;
  /**
   * 'resolve' (default) keeps the local import behavior of resolving a foreign
   * agent id when it exists here. 'ignore' always imports unassigned, which is
   * correct for remote imports where agent ids are meaningless locally.
   */
  agentIdMode?: 'resolve' | 'ignore';
  /**
   * Decompressed size caps for archive and config entries. Defaults to 15 GB,
   * which is appropriate for trusted local uploads. Remote imports pass a much
   * smaller budget because AdmZip buffers each entry in memory.
   */
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

/**
 * Import a server from an export ZIP file on disk. Always creates a new server
 * row; runtime state (status, install state, pid) is reset because nothing has
 * been installed on this host yet. The caller owns the file and is responsible
 * for removing it.
 */
export async function importServerFromPath(
  filePath: string,
  opts: ImportServerOptions = {},
): Promise<Server> {
  let zip: AdmZip;
  try {
    zip = new AdmZip(filePath);
  } catch {
    throw new BadRequestError('Invalid ZIP file');
  }

  const entries = zip.getEntries();
  const writtenFiles: string[] = [];
  let createdServerId: number | null = null;
  const maxEntryBytes = opts.maxEntryBytes ?? MAX_ENTRY_BYTES;
  const maxTotalBytes = opts.maxTotalBytes ?? MAX_TOTAL_BYTES;

  try {
    const manifestEntry = entries.find(
      (entry) => entry.entryName === 'game-server.json' && !entry.isDirectory,
    );
    if (!manifestEntry) throw new BadRequestError('Import zip is missing game-server.json');
    if (manifestEntry.header.size > MANIFEST_MAX_BYTES) {
      throw new BadRequestError('game-server.json is too large');
    }

    let raw: unknown;
    try {
      raw = JSON.parse(manifestEntry.getData().toString('utf8'));
    } catch {
      throw new BadRequestError('game-server.json is not valid JSON');
    }

    const parsed = serverManifestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ValidationError('Invalid game-server.json', parsed.error.flatten().fieldErrors);
    }
    const data = parsed.data;

    // Resolve the game by id, then by name.
    let game: Game | undefined;
    if (data.gameId) {
      [game] = await db.select().from(games).where(eq(games.id, data.gameId)).limit(1);
    }
    if (!game && data.game_name) {
      [game] = await db.select().from(games).where(eq(games.name, data.game_name)).limit(1);
    }
    if (!game) throw new BadRequestError('The game for this server does not exist');

    // A manifest from another host may reference an agent that does not exist
    // here; importing it as unassigned is safer than failing on the foreign key.
    let agentId: number | null = null;
    if (opts.agentIdMode !== 'ignore' && data.agentId != null) {
      const [agent] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(eq(agents.id, data.agentId))
        .limit(1);
      agentId = agent?.id ?? null;
    }

    const acceptedEntries = entries.filter((entry) => !entry.isDirectory);
    if (acceptedEntries.length > MAX_ENTRIES) {
      throw new BadRequestError(`Import zip contains too many entries (max ${MAX_ENTRIES})`);
    }

    let totalBytes = 0;
    let entryCount = 0;

    // Extract the archive into the server archive directory under a fresh name.
    let archive: string | null = null;
    let archiveChecksum = data.archiveChecksum ?? null;
    if (data.archive_filename && !data.archive_filename.startsWith('archive/')) {
      throw new BadRequestError('Invalid archive filename in manifest');
    }

    let archiveEntry;
    if (data.archive_filename) {
      archiveEntry = entries.find(
        (entry) => entry.entryName === data.archive_filename && !entry.isDirectory,
      );
      if (!archiveEntry) {
        throw new BadRequestError('Manifest archive entry is missing from the zip');
      }
    } else {
      archiveEntry = entries.find(
        (entry) => entry.entryName.startsWith('archive/') && !entry.isDirectory,
      );
    }

    if (archiveEntry) {
      if (!safeEntryName(archiveEntry.entryName)) {
        throw new BadRequestError('Import zip contains an invalid archive entry');
      }
      if (archiveEntry.header.size > maxEntryBytes) {
        throw new BadRequestError('Import archive entry is too large');
      }
      totalBytes += archiveEntry.header.size;
      entryCount += 1;
      if (totalBytes > maxTotalBytes) {
        throw new BadRequestError('Import zip contents exceed the maximum allowed size');
      }

      const filename = `${crypto.randomUUID()}.zip`;
      const buffer = archiveEntry.getData();
      const destination = path.join(SERVER_ARCHIVE_UPLOAD_DIR, filename);
      fs.writeFileSync(destination, buffer);
      writtenFiles.push(destination);
      archive = `${UPLOAD_SERVER_ARCHIVE_BASE_URL}/${filename}`;
      archiveChecksum = crypto.createHash('sha256').update(buffer).digest('hex');
    }

    const [created] = await db
      .insert(servers)
      .values({
        name: data.name,
        nameAuto: data.nameAuto ?? false,
        gameId: game.id,
        agentId,
        sourceRepoId: opts.sourceRepoId ?? null,
        sourceServerId: opts.sourceServerId ?? null,
        archive,
        archiveChecksum,
        executable: data.executable ?? null,
        gamedigType: data.gamedigType ?? null,
        queryPort: data.queryPort ?? null,
        serverPort: data.serverPort ?? null,
        maxPlayers: data.maxPlayers ?? null,
        serverConfig: data.serverConfig ?? null,
        serverConfigFields: data.serverConfigFields ?? null,
        autoStart: data.autoStart ?? false,
        install: data.install ?? null,
        uninstall: data.uninstall ?? null,
        play: data.play ?? null,
        stop: data.stop ?? null,
        query: data.query ?? null,
        installBlockly: data.installBlockly ?? null,
        uninstallBlockly: data.uninstallBlockly ?? null,
        playBlockly: data.playBlockly ?? null,
        stopBlockly: data.stopBlockly ?? null,
        queryBlockly: data.queryBlockly ?? null,
      })
      .returning();
    createdServerId = created!.id;

    // Extract config files.
    for (const entry of entries) {
      if (!entry.entryName.startsWith('configs/') || entry.isDirectory) continue;
      if (!safeEntryName(entry.entryName)) {
        throw new BadRequestError('Import zip contains an invalid config entry');
      }
      if (entry.header.size > maxEntryBytes) {
        throw new BadRequestError('Import config entry is too large');
      }
      totalBytes += entry.header.size;
      entryCount += 1;
      if (totalBytes > maxTotalBytes || entryCount > MAX_ENTRIES) {
        throw new BadRequestError('Import zip contents exceed the maximum allowed size');
      }

      const original = path.basename(entry.entryName);
      const manifestConfig = (data.configs ?? []).find((c) => c.filename === original);
      const ext = path.extname(original).toLowerCase().replace(/[^a-z0-9]/g, '');
      const filename = `${crypto.randomUUID()}${ext ? `.${ext}` : ''}`;
      const buffer = entry.getData();
      const destination = path.join(SERVER_CONFIG_UPLOAD_DIR, filename);
      fs.writeFileSync(destination, buffer);
      writtenFiles.push(destination);

      await db.insert(serverConfigs).values({
        serverId: createdServerId,
        name: manifestConfig?.name ?? original,
        description: manifestConfig?.description ?? null,
        filename: original.slice(0, 255),
        path: destination,
        url: `${UPLOAD_SERVER_CONFIG_BASE_URL}/${filename}`,
        size: buffer.length,
      });
    }

    return created!;
  } catch (err) {
    // Remove anything extracted plus the server row (cascades its configs).
    for (const filePath of writtenFiles) {
      try { fs.unlinkSync(filePath); } catch { /* ignore */ }
    }
    if (createdServerId != null) {
      try {
        await db.delete(servers).where(eq(servers.id, createdServerId));
      } catch { /* ignore */ }
    }
    throw err;
  }
}

/**
 * Import a server from a freshly uploaded export ZIP. Removes the temporary
 * upload file in all cases.
 */
export async function importServer(file: Express.Multer.File): Promise<Server> {
  try {
    return await importServerFromPath(file.path);
  } finally {
    try { fs.unlinkSync(file.path); } catch { /* ignore */ }
  }
}

/** Load everything needed for an export. */
export async function loadServerForExport(id: number): Promise<{
  server: Server;
  game?: { id: string; name: string };
  configs: ServerConfig[];
}> {
  const [server] = await db.select().from(servers).where(eq(servers.id, id)).limit(1);
  if (!server) throw new NotFoundError('Server not found');

  const [game] = await db.select().from(games).where(eq(games.id, server.gameId)).limit(1);
  const configs = await db
    .select()
    .from(serverConfigs)
    .where(eq(serverConfigs.serverId, id));

  return {
    server,
    game: game ? { id: game.id, name: game.name } : undefined,
    configs,
  };
}
