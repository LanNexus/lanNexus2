import { isDeepStrictEqual } from 'node:util';
import type { RepoRevision } from '@/modules/repos/importer/revision-selection';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { type ZipPlan } from '@/shared/utils/zip-export';
import { readZip } from '@/shared/utils/zip-reader';
import { env } from '@/config';
import { acquireTransferLease, assertTransferLease, type TransferLease } from '@/shared/utils/transfer-admission';
import { z } from 'zod';
import { prepareLibraryFiles, emptyLibraryFilesBundle, libraryFilesBundleSchema, extractLibraryFile, validateExtractedLibraryFiles, assertLibraryFilesMatch, insertLibraryFiles, type PreparedLibraryFiles, type ExtractedLibraryFile, type LibraryFilesBundle } from '@/modules/library-files/library-files.bundle';
import { libraryFileDownloadUrl, parseLibraryFileIdFromUrl, resolveServerConfigFields, serverConfigFieldsSchema, serverConfigSchema } from '@/modules/servers/servers.config';
import { serverDescriptionSchema, steamAppIdSchema } from '@/modules/servers/servers.validation';
import { fileReferencesSchema, remapBlocklyReferences } from '@/modules/servers/servers.file-references';
import { recordImportedScriptReview, scriptReferences, scriptReviewOperations } from '@/modules/servers/servers.script-review';
import { assertServerPortsAvailable } from '@/modules/servers/servers.ports';
import { withResolvedLibraryFiles } from '@/modules/library-files/library-files.import';
import { retireLibraryFile } from '@/modules/library-files/library-files.storage';
import { libraryFiles as libraryFileRows } from '@/db/schema';
import { version as appVersion } from '../../../package.json';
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

const MAX_ENTRY_BYTES = 64 * 1024 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024 * 1024;
const MAX_ENTRIES = 1000;
// The manifest is metadata, not content; keep it small so a malicious archive
// cannot force a large allocation before parsing.
const MANIFEST_MAX_BYTES = 1_000_000;

export type ServerExport = ZipPlan;

/**
 * Export a server as a ZIP containing game-server.json plus the archive and
 * config files. Mirrors the game export pattern.
 */
export function exportServer(
  server: Server,
  game: { id: string; name: string } | undefined,
  configs: ServerConfig[],
  libraryFiles: PreparedLibraryFiles = emptyLibraryFilesBundle(),
  options: { omitStatus?: boolean; manifestId?: string } = {},
): ServerExport {
  const entries: ZipPlan['entries'] = [];
  const serverConfigLibraryFiles = resolveServerConfigFields(server.serverConfigFields, server.serverConfig)
    .flatMap((field) => {
      if (field.type !== 'library-file' || !server.serverConfig || !Object.hasOwn(server.serverConfig, field.key)) return [];
      const sourceUrl = server.serverConfig[field.key];
      const sourceId = typeof sourceUrl === 'string' ? parseLibraryFileIdFromUrl(sourceUrl, env.API_PREFIX) : undefined;
      const reference = libraryFiles.sourceEntries.find(item => item.sourceId === sourceId);
      if (sourceId === undefined || !reference) throw new BadRequestError(`Server configuration file "${field.key}" is not included in the export`);
      return [{ key: field.key, sourceId, sourceUrl: sourceUrl as string, entry: reference.entry }];
    });

  const archiveFilename = server.archive
    ? `archive/server-archive${path.extname(server.archive)}`
    : null;

  const manifest: Record<string, unknown> = {
    ...server,
    appVersion,
    libraryFiles: libraryFiles.manifest,
    fileReferences: {
      version: 1,
      libraryFiles: libraryFiles.sourceEntries,
      serverConfigLibraryFiles,
      configs: configs.flatMap((config) => {
        const filePath = serverConfigUrlToPath(config.url);
        return filePath && fs.existsSync(filePath)
          ? [{ name: config.name, sourceUrl: config.url, entry: `configs/${path.basename(config.filename)}` }]
          : [];
      }),
    },
    game_name: game?.name ?? null,
    archive_filename: archiveFilename,
    configs: configs.map((config) => ({
      name: config.name,
      description: config.description,
      filename: config.filename,
      size: config.size,
    })),
  };
  delete manifest.sourceRepoGeneration;
  delete manifest.sourceRevision;
  delete manifest.sourceRevisionDigest;
  if (options.omitStatus) delete manifest.status;
  if (options.manifestId !== undefined) manifest.id = options.manifestId;
  entries.push({ name: 'game-server.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) });
  entries.push(...libraryFiles.entries);

  if (server.archive && archiveFilename) {
    const filePath = serverArchiveUrlToPath(server.archive);
    if (filePath && fs.existsSync(filePath)) {
      entries.push({ name: archiveFilename, path: filePath });
    }
  }

  for (const config of configs) {
    const filePath = serverConfigUrlToPath(config.url);
    if (filePath && fs.existsSync(filePath)) {
      entries.push({ name: `configs/${path.basename(config.filename)}`, path: filePath });
    }
  }

  const safeName = server.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  return { entries, filename: `${safeName}-${server.id}.zip` };
}

export const serverManifestSchema = z
  .object({
    name: z.string().min(1).max(255),
    description: serverDescriptionSchema,
    libraryFiles: libraryFilesBundleSchema.optional(),
    fileReferences: fileReferencesSchema.optional(),
    nameAuto: z.boolean().optional(),
    // Optional so a manifest that only carries game_name can still be imported.
    gameId: z.string().max(64).optional(),
    agentId: z.coerce.number().int().positive().nullable().optional(),
    archiveChecksum: z.string().max(128).nullable().optional(),
    executable: z.string().max(255).nullable().optional(),
    steamAppId: steamAppIdSchema.nullable().optional(),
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
   * Decompressed size caps, enforced on both declared and actual bytes.
   */
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  signal?: AbortSignal;
  lease?: TransferLease;
  expectedLibraryFiles?: LibraryFilesBundle;
  expectedManifest?: unknown;
  revision?: RepoRevision;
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
  const lease = opts.lease ?? acquireTransferLease();
  assertTransferLease(lease);
  const timeout = AbortSignal.timeout(env.HTTP_TRANSFER_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const writtenFiles: string[] = [];
  const maxEntryBytes = opts.maxEntryBytes ?? env.REPO_IMPORT_MAX_ENTRY_BYTES ?? MAX_ENTRY_BYTES;
  const maxTotalBytes = opts.maxTotalBytes ?? env.REPO_IMPORT_MAX_TOTAL_BYTES ?? MAX_TOTAL_BYTES;

  try {
    if ((await fs.promises.stat(filePath)).size > env.SERVER_IMPORT_MAX_BYTES) throw new BadRequestError('Import ZIP exceeds the transfer size limit');
    let raw: unknown;
    const libraryFiles: ExtractedLibraryFile[] = [];
    const extracted: Array<{ name: string; destination: string; filename: string; size: number; checksum: string }> = [];
    await fs.promises.mkdir(SERVER_ARCHIVE_UPLOAD_DIR, { recursive: true });
    await fs.promises.mkdir(SERVER_CONFIG_UPLOAD_DIR, { recursive: true });
    await readZip(filePath, { maxEntryBytes, maxTotalBytes, maxEntries: MAX_ENTRIES, signal }, async (source) => {
      const name = source.entry.fileName;
      const libraryFile = await extractLibraryFile(source, writtenFiles);
      if (libraryFile) { libraryFiles.push(libraryFile); return; }
      if (name === 'game-server.json') {
        if (source.entry.uncompressedSize > MANIFEST_MAX_BYTES) throw new BadRequestError('game-server.json is too large');
        const buffer = await source.readSmall(MANIFEST_MAX_BYTES);
        try { raw = JSON.parse(buffer.toString('utf8')); }
        catch { throw new BadRequestError('game-server.json is not valid JSON'); }
      } else if (/^(archive|configs)\/[^/]+$/.test(name)) {
        const isArchive = name.startsWith('archive/');
        if (name.includes('..')) throw new BadRequestError(`Import zip contains an invalid ${isArchive ? 'archive' : 'config'} entry`);
        const ext = isArchive ? 'zip' : path.extname(name).toLowerCase().replace(/[^a-z0-9]/g, '');
        const filename = `${crypto.randomUUID()}${ext ? `.${ext}` : ''}`;
        const destination = path.join(isArchive ? SERVER_ARCHIVE_UPLOAD_DIR : SERVER_CONFIG_UPLOAD_DIR, filename);
        const result = await source.extract(destination, isArchive ? Math.min(maxEntryBytes, env.ARCHIVE_UPLOAD_MAX_BYTES) : maxEntryBytes, () => writtenFiles.push(destination));
        extracted.push({ name, filename, destination, ...result });
      }
    });
    if (raw === undefined) throw new BadRequestError('Import zip is missing game-server.json');
    if (opts.expectedManifest !== undefined && !isDeepStrictEqual(raw, opts.expectedManifest)) {
      throw new BadRequestError('Embedded manifest does not match the selected revision');
    }

    const parsed = serverManifestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ValidationError('Invalid game-server.json', parsed.error.flatten().fieldErrors);
    }
    const data = parsed.data;
    if (opts.expectedLibraryFiles !== undefined) assertLibraryFilesMatch(data.libraryFiles, opts.expectedLibraryFiles);
    const validatedLibraryFiles = await validateExtractedLibraryFiles(data.libraryFiles, libraryFiles, signal);
    if (data.fileReferences) {
      const entries = new Set((data.libraryFiles?.items ?? []).map(item => item.path));
      if (data.fileReferences.libraryFiles.length !== entries.size || data.fileReferences.libraryFiles.some(item => !entries.has(item.entry))) {
        throw new BadRequestError('Library file references do not match the manifest');
      }
      for (const config of data.fileReferences.configs) {
        const matchingEntries = extracted.filter(entry => entry.name === config.entry);
        const matchingConfigs = (data.configs ?? []).filter(item => `configs/${path.basename(item.filename)}` === config.entry && item.name === config.name);
        if (matchingEntries.length !== 1 || matchingConfigs.length !== 1) throw new BadRequestError('Config file references do not match the manifest');
      }
    }
    const configLibraryReferences = data.fileReferences?.serverConfigLibraryFiles ?? [];
    const sourceConfig = data.serverConfig ?? {};
    const sourceFields = resolveServerConfigFields(data.serverConfigFields ?? null, data.serverConfig ?? null);
    for (const field of sourceFields) {
      if (field.type !== 'library-file' || !Object.hasOwn(sourceConfig, field.key)) continue;
      const matches = configLibraryReferences.filter(reference => reference.key === field.key);
      if (matches.length !== 1 || sourceConfig[field.key] !== matches[0]!.sourceUrl) {
        throw new BadRequestError('Server configuration library file references do not match the manifest');
      }
    }
    for (const reference of configLibraryReferences) {
      const libraryReference = data.fileReferences?.libraryFiles.find(item => item.sourceId === reference.sourceId && item.entry === reference.entry);
      const field = sourceFields.find(item => item.key === reference.key && item.type === 'library-file');
      if (!libraryReference || !field || !Object.hasOwn(sourceConfig, reference.key) ||
          sourceConfig[reference.key] !== reference.sourceUrl ||
          parseLibraryFileIdFromUrl(reference.sourceUrl, env.API_PREFIX) !== reference.sourceId) {
        throw new BadRequestError('Server configuration library file references do not match the manifest');
      }
    }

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

    // Extract the archive into the server archive directory under a fresh name.
    let archive: string | null = null;
    let archiveChecksum: string | null = null;
    if (data.archive_filename && !/^archive\/[^/]+$/.test(data.archive_filename)) {
      throw new BadRequestError('Invalid archive filename in manifest');
    }

    let archiveEntry;
    if (data.archive_filename) {
      archiveEntry = extracted.find((entry) => entry.name === data.archive_filename);
      if (!archiveEntry) {
        throw new BadRequestError('Manifest archive entry is missing from the zip');
      }
    } else {
      archiveEntry = extracted.find((entry) => entry.name.startsWith('archive/'));
    }

    if (archiveEntry) {
      archive = `${UPLOAD_SERVER_ARCHIVE_BASE_URL}/${archiveEntry.filename}`;
      archiveChecksum = archiveEntry.checksum;
    }

    // Unreferenced archive entries must not leave orphaned public uploads.
    for (const entry of extracted) {
      if (entry.name.startsWith('archive/') && entry !== archiveEntry) await fs.promises.rm(entry.destination, { force: true });
    }

    signal.throwIfAborted();
    const imported = await withResolvedLibraryFiles(data.libraryFiles, validatedLibraryFiles, signal, (tx, selections) => {
      const currentGame = tx.select().from(games).where(eq(games.id, game.id)).get();
      if (!currentGame) throw new BadRequestError('The game for this server does not exist');
      assertServerPortsAvailable(tx, {
        gameId: game.id, agentId, serverPort: data.serverPort ?? null, queryPort: data.queryPort ?? null,
      }, currentGame.queryPort);
      const [created] = tx
        .insert(servers)
        .values({
          name: data.name,
          description: data.description ?? null,
          nameAuto: data.nameAuto ?? false,
          gameId: game.id,
          agentId,
          sourceRepoId: opts.sourceRepoId ?? null,
          sourceServerId: opts.sourceServerId ?? null,
          sourceRepoGeneration: opts.revision?.generation ?? null,
          sourceRevision: opts.revision?.revision ?? null,
          sourceRevisionDigest: opts.revision?.sha256 ?? null,
          archive,
          archiveChecksum,
          executable: data.executable ?? null,
          steamAppId: data.steamAppId ?? null,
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
        .returning().all();

      // Commit config metadata with the server, only after every stream closed.
      const libraryIds = insertLibraryFiles(tx, 'server', created!.id, data.libraryFiles, validatedLibraryFiles, selections);
      for (const entry of extracted) {
        if (!entry.name.startsWith('configs/')) continue;
        const original = path.basename(entry.name);
        const manifestConfig = (data.configs ?? []).find((c) => c.filename === original);

        tx.insert(serverConfigs).values({
          serverId: created!.id,
          name: manifestConfig?.name ?? original,
          description: manifestConfig?.description ?? null,
          filename: original.slice(0, 255),
          path: entry.destination,
          url: `${UPLOAD_SERVER_CONFIG_BASE_URL}/${entry.filename}`,
          size: entry.size,
        }).run();
      }
      if (!data.fileReferences) {
        for (const operation of scriptReviewOperations) {
          recordImportedScriptReview(tx, created!.id, operation, scriptReferences(created![`${operation}Blockly`]).length > 0 || /\bdownload(?:LibraryFile|ServerConfig)\s*\(/.test(created![operation] ?? ''));
        }
        return created!;
      }
      const sourceFiles = data.fileReferences.libraryFiles.map(reference => {
        const item = data.libraryFiles!.items.find(file => file.path === reference.entry)!;
        return { id: reference.sourceId, name: item.name, originalFilename: item.originalFilename };
      });
      const destinationFiles = [...new Set(libraryIds.values())].map(id => {
        const file = tx.select().from(libraryFileRows).where(eq(libraryFileRows.id, id)).get()!;
        return { id: file.id, name: file.name, originalFilename: file.originalFilename };
      });
      const sourceConfigs = (data.configs ?? []).map(config => ({
        name: config.name,
        url: data.fileReferences!.configs.find(reference => reference.entry === `configs/${path.basename(config.filename)}`)?.sourceUrl ?? '',
      }));
      const destinationConfigs = tx.select({ name: serverConfigs.name, url: serverConfigs.url })
        .from(serverConfigs).where(eq(serverConfigs.serverId, created!.id)).all();
      const sourceContext = { serverConfigs: sourceConfigs, serverConfigFields: data.serverConfigFields ?? [], serverLibraryFiles: sourceFiles };
      const destinationContext = { serverConfigs: destinationConfigs, serverConfigFields: data.serverConfigFields ?? [], serverLibraryFiles: destinationFiles };
      const idMap = new Map(data.fileReferences.libraryFiles.map(reference => [String(reference.sourceId), String(libraryIds.get(reference.entry)!)]));
      const serverConfig = created!.serverConfig ? { ...created!.serverConfig } : null;
      for (const reference of configLibraryReferences) {
        const destinationId = libraryIds.get(reference.entry);
        if (destinationId === undefined) throw new BadRequestError('Server configuration library file is missing from the import');
        serverConfig![reference.key] = libraryFileDownloadUrl(destinationId, env.API_PREFIX, env.APP_URL);
      }
      const changes: Partial<Server> = { serverConfig };
      const needsReview = new Map<string, boolean>();
      for (const operation of scriptReviewOperations) {
        const workspaceKey = `${operation}Blockly` as const;
        const result = remapBlocklyReferences(operation, created![operation], created![workspaceKey], sourceContext, destinationContext, idMap);
        changes[operation] = result.script;
        changes[workspaceKey] = result.workspace;
        needsReview.set(operation, result.review);
      }
      const updated = tx.update(servers).set(changes).where(eq(servers.id, created!.id)).returning().get()!;
      for (const operation of scriptReviewOperations) recordImportedScriptReview(tx, updated.id, operation, needsReview.get(operation)!);
      return updated;
    });
    writtenFiles.length = 0;
    await Promise.all(imported.discarded.map(file => retireLibraryFile(file)));
    return imported.value;
  } catch (err) {
    // The metadata transaction rolls back independently of filesystem cleanup.
    for (const filePath of writtenFiles) {
      try { fs.unlinkSync(filePath); } catch { /* ignore */ }
    }
    throw err;
  } finally {
    if (!opts.lease) lease.release();
  }
}

/**
 * Import a server from a freshly uploaded export ZIP. Removes the temporary
 * upload file in all cases.
 */
export async function importServer(file: Express.Multer.File, signal?: AbortSignal, existingLease?: TransferLease): Promise<Server> {
  let lease: TransferLease | undefined;
  try {
    lease = existingLease ?? acquireTransferLease();
    assertTransferLease(lease);
    return await importServerFromPath(file.path, { signal, lease });
  } finally {
    try { fs.unlinkSync(file.path); } catch { /* ignore */ }
    if (!existingLease) lease?.release();
  }
}

/** Load everything needed for an export. */
export async function loadServerForExport(id: number): Promise<{
  server: Server;
  game?: { id: string; name: string };
  configs: ServerConfig[];
  libraryFiles: Awaited<ReturnType<typeof prepareLibraryFiles>>;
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
    libraryFiles: await prepareLibraryFiles('server', id),
  };
}
