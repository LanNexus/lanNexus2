import { closeSync, constants, createReadStream, createWriteStream, fstatSync, lstatSync, openSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { eq } from 'drizzle-orm';
import { env } from '@/config';
import { db } from '@/db/client';
import { servers, serverConfigs, serverLibraryFiles, type ServerConfig } from '@/db/schema';
import { SERVER_CONFIG_UPLOAD_DIR, UPLOAD_SERVER_CONFIG_BASE_URL, serverConfigUrlToPath } from '@/middleware/upload';
import { ConflictError, NotFoundError } from '@/shared/errors';
import { acquireTransfer } from '@/shared/utils/transfer-admission';
import { resolveScripts } from '@/modules/servers/servers.service';

const operations = ['install', 'uninstall', 'play', 'stop', 'query'] as const;

async function copyConfig(config: ServerConfig, signal: AbortSignal, ownedFiles: string[]) {
  signal.throwIfAborted();
  const sourcePath = serverConfigUrlToPath(config.url);
  const unavailable = () => new ConflictError(`Config file "${config.name}" is missing or unavailable for cloning`);
  if (!sourcePath || sourcePath !== path.resolve(config.path)) throw unavailable();

  let source: number;
  try {
    source = openSync(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ELOOP') throw unavailable();
    throw error;
  }
  const filename = `${crypto.randomUUID()}${path.extname(sourcePath)}`;
  const destination = path.join(SERVER_CONFIG_UPLOAD_DIR, filename);
  let original;
  let target: number;
  try {
    original = fstatSync(source);
    if (!original.isFile()) throw unavailable();
    target = openSync(destination, 'wx', 0o600);
  } catch (error) {
    closeSync(source);
    throw error;
  }
  ownedFiles.push(destination);
  // The streams close their descriptors on success or cancellation.
  await pipeline(createReadStream(sourcePath, { fd: source }), createWriteStream(destination, { fd: target }), { signal });
  return {
    sourcePath,
    original,
    name: config.name,
    description: config.description,
    filename: config.filename,
    path: destination,
    url: `${UPLOAD_SERVER_CONFIG_BASE_URL}/${filename}`,
    size: original.size,
  };
}

export async function cloneServer(id: number, clientSignal: AbortSignal) {
  if (!db.select({ id: servers.id }).from(servers).where(eq(servers.id, id)).get()) {
    throw new NotFoundError('Server not found');
  }
  const release = acquireTransfer();
  const ownedFiles: string[] = [];
  try {
    const signal = AbortSignal.any([clientSignal, AbortSignal.timeout(env.HTTP_TRANSFER_TIMEOUT_MS)]);
    const configs = db.select().from(serverConfigs)
      .where(eq(serverConfigs.serverId, id)).orderBy(serverConfigs.id).all();
    const copies: Awaited<ReturnType<typeof copyConfig>>[] = [];
    const urls = new Map<string, string>();
    for (const config of configs) {
      const copy = await copyConfig(config, signal, ownedFiles);
      copies.push(copy);
      urls.set(config.url, copy.url);
    }
    const rewrite = (text: string) => text.replace(
      /\/uploads\/servers\/configs\/[\w-]+(?:\.[a-z0-9]+)?(?![\w./-])/gi,
      (url) => urls.get(url) ?? url,
    );

    signal.throwIfAborted();
    const cloned = db.transaction((tx) => {
      const source = tx.select().from(servers).where(eq(servers.id, id)).get();
      if (!source) throw new NotFoundError('Server not found');
      const currentConfigs = tx.select().from(serverConfigs)
        .where(eq(serverConfigs.serverId, id)).orderBy(serverConfigs.id).all();
      if (JSON.stringify(currentConfigs) !== JSON.stringify(configs) || copies.some(({ sourcePath, original }) => {
        const current = lstatSync(sourcePath, { throwIfNoEntry: false });
        return !current || current.dev !== original.dev || current.ino !== original.ino ||
          current.size !== original.size || current.mtimeMs !== original.mtimeMs || current.ctimeMs !== original.ctimeMs;
      })) throw new ConflictError('Server config files changed during cloning; try again');

      const scripts = resolveScripts(source);
      for (const operation of operations) {
        const script = scripts[operation];
        if (script !== null) scripts[operation] = rewrite(script);
        const key = `${operation}Blockly` as const;
        const workspace = scripts[key];
        if (workspace && urls.size) scripts[key] = JSON.parse(rewrite(JSON.stringify(workspace)));
      }
      const suffix = ' (Copy)';
      const copy = tx.insert(servers).values({
        name: `${source.name.slice(0, 255 - suffix.length).trimEnd()}${suffix}`,
        description: source.description,
        gameId: source.gameId,
        archive: source.archive,
        archiveChecksum: source.archiveChecksum,
        executable: source.executable,
        gamedigType: source.gamedigType,
        queryPort: source.queryPort,
        serverPort: source.serverPort,
        maxPlayers: source.maxPlayers,
        serverConfig: source.serverConfig,
        serverConfigFields: source.serverConfigFields,
        ...scripts,
      }).returning().get()!;

      for (const { sourcePath, original, ...config } of copies) {
        tx.insert(serverConfigs).values({ ...config, serverId: copy.id }).run();
      }
      const files = tx.select({ libraryFileId: serverLibraryFiles.libraryFileId }).from(serverLibraryFiles)
        .where(eq(serverLibraryFiles.serverId, id)).all();
      for (const { libraryFileId } of files) {
        tx.insert(serverLibraryFiles).values({ serverId: copy.id, libraryFileId }).run();
      }
      return copy;
    });
    ownedFiles.length = 0;
    return cloned;
  } finally {
    try {
      await Promise.allSettled(ownedFiles.map((filename) => unlink(filename)));
    } finally {
      release();
    }
  }
}
