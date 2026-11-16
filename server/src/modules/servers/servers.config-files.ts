import type { Request } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { APP_ROOT } from '@/config';
import { db } from '@/db/client';
import { games, servers, serverConfigs } from '@/db/schema';
import { serverConfigUrlToPath } from '@/middleware/upload';
import { BadRequestError, ConflictError, InternalError, NotFoundError } from '@/shared/errors';
import { GAME_FILE_FIELDS, referencedUploadPath } from '@/shared/utils/upload-cleanup';
import { parseServerId } from '@/modules/servers/parse-id';
import { ServerConfigResource } from '@/modules/servers/servers.resource';
import type { UpdateConfigContentInput } from '@/modules/servers/servers.validation';
import { CONFIG_CONTENT_MAX_BYTES } from '@/modules/servers/servers.config-content-limits';

const revisionOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function assertText(content: string): void {
  // Encoding lone UTF-16 surrogates would silently replace them with U+FFFD.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(content) ||
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(content)) {
    throw new BadRequestError('Config must contain UTF-8 text without binary control characters');
  }
}

function configFor(req: Request) {
  const id = parseServerId(String(req.params.id));
  const configId = parseServerId(String(req.params.configId));
  const config = db.select().from(serverConfigs).where(and(
    eq(serverConfigs.id, configId), eq(serverConfigs.serverId, id),
  )).get();
  if (!config || !db.select({ id: servers.id }).from(servers).where(eq(servers.id, id)).get()) {
    throw new NotFoundError('Config not found');
  }
  return config;
}

/** No symlink components, including ancestors outside the upload directory. */
function assertParents(filePath: string): void {
  let directory = path.dirname(filePath);
  for (;;) {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new BadRequestError('Unsafe config directory');
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
}

function safePath(config: typeof serverConfigs.$inferSelect): string {
  const target = serverConfigUrlToPath(config.url);
  if (!target || target !== path.resolve(config.path)) throw new BadRequestError('Config is not a safe local upload');
  assertParents(target);
  return target;
}

function assertUnshared(config: typeof serverConfigs.$inferSelect, target: string): void {
  const aliases = (url: string | null) => !!url && referencedUploadPath(url) === target;
  for (const other of db.select().from(serverConfigs).all()) {
    if (other.id !== config.id && (path.resolve(other.path) === target || aliases(other.url))) {
      throw new BadRequestError('Shared config files cannot be edited');
    }
  }
  for (const game of db.select({
    archive: games.archive, icon: games.icon, logo: games.logo,
    headerImage: games.headerImage, imageCard: games.imageCard, heroImage: games.heroImage,
  }).from(games).all()) {
    if (GAME_FILE_FIELDS.some((field) => aliases(game[field]))) throw new BadRequestError('Shared config files cannot be edited');
  }
  for (const server of db.select({ archive: servers.archive }).from(servers).all()) {
    if (aliases(server.archive)) throw new BadRequestError('Shared config files cannot be edited');
  }
}

function readConfig(target: string) {
  // O_NONBLOCK prevents opening a substituted FIFO from blocking the API.
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new BadRequestError('Config must be a regular, unshared file');
    if (stat.size > CONFIG_CONTENT_MAX_BYTES) throw new BadRequestError('Config exceeds the 10 MiB editing limit');
    const buffer = Buffer.alloc(CONFIG_CONTENT_MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, length);
      if (!count) break;
      length += count;
    }
    if (length > CONFIG_CONTENT_MAX_BYTES) throw new BadRequestError('Config exceeds the 10 MiB editing limit');
    const bytes = buffer.subarray(0, length);
    let content: string;
    try {
      // ignoreBOM means retain U+FEFF in the decoded string, not strip it.
      content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new BadRequestError('Config is not valid UTF-8');
    }
    assertText(content);
    const after = fs.fstatSync(fd);
    const entry = fs.lstatSync(target);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs ||
        !entry.isFile() || entry.nlink !== 1 || entry.ino !== stat.ino || entry.dev !== stat.dev) {
      throw new ConflictError('Config changed while reading; reload before saving');
    }
    return { bytes, content, revision: revisionOf(bytes), stat };
  } finally {
    fs.closeSync(fd);
  }
}

function fileError(error: unknown): never {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') throw new NotFoundError('Config file not found');
  if (code === 'ELOOP' || code === 'ENOTDIR') throw new BadRequestError('Unsafe config path');
  throw error;
}

export async function getServerConfigContent(req: Request) {
  try {
    const config = configFor(req);
    const target = safePath(config);
    assertUnshared(config, target);
    const { content, revision } = readConfig(target);
    return { content, revision, maxBytes: CONFIG_CONTENT_MAX_BYTES };
  } catch (error) { fileError(error); }
}

export async function updateServerConfigContent(req: Request) {
  const input = req.body as UpdateConfigContentInput;
  assertText(input.content);
  const bytes = Buffer.from(input.content, 'utf8');
  if (bytes.length > CONFIG_CONTENT_MAX_BYTES) throw new BadRequestError('Config exceeds the 10 MiB editing limit');
  let staging: string | undefined;
  let target: string | undefined;
  let replaced = false;
  try {
    const initial = configFor(req);
    target = safePath(initial);
    const stagingRoot = path.join(APP_ROOT, 'tmp');
    fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    assertParents(path.join(stagingRoot, 'placeholder'));
    staging = fs.mkdtempSync(path.join(stagingRoot, 'config-edit-'));
    if (fs.statSync(staging).dev !== fs.statSync(path.dirname(target)).dev) {
      throw new BadRequestError('Config staging must be on the same filesystem');
    }
    const next = path.join(staging, 'next');
    const previous = path.join(staging, 'previous');
    fs.writeFileSync(next, bytes, { flag: 'wx', mode: 0o600 });
    // All comparison, reference checks, replacement and metadata writes are
    // synchronous under SQLite's writer lock. No async work may enter here.
    const updated = db.transaction((tx) => {
      const config = configFor(req);
      if (safePath(config) !== target || config.url !== initial.url) throw new ConflictError('Config changed; reload before saving');
      assertUnshared(config, target!);
      const current = readConfig(target!);
      if (current.revision !== input.revision.toLowerCase()) throw new ConflictError('Config changed; reload before saving');
      fs.writeFileSync(previous, current.bytes, { flag: 'wx', mode: current.stat.mode & 0o777 });
      fs.chmodSync(previous, current.stat.mode & 0o777);
      fs.chmodSync(next, current.stat.mode & 0o777);
      assertParents(target!);
      const entry = fs.lstatSync(target!);
      if (!entry.isFile() || entry.nlink !== 1 || entry.dev !== current.stat.dev || entry.ino !== current.stat.ino) {
        throw new ConflictError('Config changed; reload before saving');
      }
      fs.renameSync(next, target!);
      replaced = true;
      try {
        const row = tx.update(serverConfigs).set({ size: bytes.length }).where(and(
          eq(serverConfigs.id, config.id), eq(serverConfigs.serverId, config.serverId),
        )).returning().get();
        if (!row) throw new ConflictError('Config was removed');
        return row;
      } catch (error) {
        // Restore before releasing the writer lock on a statement failure.
        fs.renameSync(previous, target!);
        replaced = false;
        throw error;
      }
    }, { behavior: 'immediate' });
    replaced = false;
    return { config: ServerConfigResource.make(updated), revision: revisionOf(bytes) };
  } catch (error) {
    if (replaced && staging && target) {
      try { fs.renameSync(path.join(staging, 'previous'), target); }
      catch (rollbackError) {
        console.error('Config byte rollback failed; retained private recovery file', staging, rollbackError);
        staging = undefined;
        throw new InternalError('Config save and byte rollback failed; administrator recovery required');
      }
    }
    fileError(error);
  } finally {
    if (staging) {
      try { fs.rmSync(staging, { recursive: true, force: true }); }
      catch (error) { console.error('Failed to clean private config staging directory', staging, error); }
    }
  }
}
