import { lstat, mkdir, rm, rename, copyFile, open, chmod } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { resolve, relative, isAbsolute, dirname, join } from 'node:path';
import { createInflateRaw } from 'node:zlib';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHmac } from 'node:crypto';

export const MAX_DOWNLOAD = 15 * 1024 * 1024 * 1024;
export const MAX_EXPANDED = 30 * 1024 * 1024 * 1024;
export const MAX_ZIP_METADATA = 16 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;
const STREAM_COLLECTION_BYTES = 8 * 1024 * 1024;
const DOWNLOAD_RANGE_BYTES = 16 * 1024 * 1024;
const MAX_UNRANGED_DOWNLOAD = 256 * 1024 * 1024;
export type ServerConfigTemplateValues = Record<string, string | undefined>;

function createServerConfigInterpolator(values: ServerConfigTemplateValues) {
  const replacements = Object.entries(values)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')
    .map(([key, value]) => [`{{${key}}}`, value] as const);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const tokens = replacements.map(([token]) => token);
  let pending = '';

  const replace = (text: string) => {
    if (!tokens.length) return text;
    const pattern = new RegExp(tokens.map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    return text.replace(pattern, token => replacements.find(([candidate]) => candidate === token)![1]);
  };

  return {
    push(bytes: Uint8Array): string {
      pending += decoder.decode(bytes, { stream: true });
      let holdLength = 0;
      for (const token of tokens) {
        const maxPrefix = Math.min(token.length - 1, pending.length);
        for (let length = maxPrefix; length > holdLength; length--) {
          if (token.startsWith(pending.slice(-length))) holdLength = length;
        }
      }
      const safeLength = pending.length - holdLength;
      const output = replace(pending.slice(0, safeLength));
      pending = pending.slice(safeLength);
      return output;
    },
    finish(): string {
      pending += decoder.decode();
      const output = replace(pending);
      pending = '';
      return output;
    },
  };
}

export function validateWindowsRelativePath(path: string): void {
  for (const part of path.split(/[\\/]/)) {
    if (!part || part === '.') continue;
    if (part === '..' || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) throw new Error('Unsafe Windows path component');
  }
}

/** Helpers defend against accidental escapes; trusted administrator JS is NOT a sandbox. */
export async function confinedPath(root: string, ...parts: string[]): Promise<string> {
  if (process.platform === 'win32') {
    for (const part of parts) {
      if (/^(?:\\\\|\\\?\\)/.test(part)) throw new Error('Windows device and UNC paths are unsupported');
      validateWindowsRelativePath(part.replace(/^[a-z]:[\\/]/i, ''));
    }
    // Check the root ancestry as well as descendants (including junctions).
    for (let ancestor = resolve(root);; ancestor = dirname(ancestor)) {
      if ((await lstat(ancestor)).isSymbolicLink()) throw new Error('Reparse install roots are unsupported');
      if (ancestor === dirname(ancestor)) break;
    }
  }
  const target = resolve(root, ...parts.filter(Boolean));
  const rel = relative(root, target);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Path escapes server install root');
  let current = root;
  for (const part of ['', ...rel.split(/[\\/]/).filter(Boolean)]) {
    current = join(current, part);
    try { if ((await lstat(current)).isSymbolicLink()) throw new Error('Symbolic links are not supported'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return target;
}

export async function downloadUpload(controller: string, source: string, destination: string, checksum?: string): Promise<void> {
  await downloadControllerFile(controller, source, destination, 'upload', checksum);
}

export async function downloadLibraryZip(controller: string, source: string, destination: string): Promise<void> {
  await downloadControllerFile(controller, source, destination, 'library');
}

async function downloadControllerFile(
  controller: string, source: string, destination: string, kind: 'upload' | 'library', checksum?: string,
  templateValues?: ServerConfigTemplateValues,
): Promise<void> {
  const url = new URL(source, controller);
  const controllerOrigin = new URL(controller).origin;
  const reasons: string[] = [];
  if (url.origin !== controllerOrigin) {
    reasons.push(`download origin ${url.origin} does not match controller origin ${controllerOrigin}; check the server's AGENT_ACCESS_URL and saved script/config URLs`);
  }
  if (url.username || url.password) reasons.push('URL credentials are not allowed');
  if (url.search || url.hash) reasons.push('URL query strings and fragments are not allowed');
  if (kind === 'upload' && !/^\/uploads\/(?:games|servers)\//.test(url.pathname)) {
    reasons.push('path must start with /uploads/games/ or /uploads/servers/');
  }
  if (kind === 'library' && !/^\/(?:[^/]+\/)*library-files\/[1-9]\d*\/download$/.test(url.pathname)) {
    reasons.push('path must be a library file download endpoint');
  }
  if (/%|\\/.test(url.pathname)) reasons.push('encoded paths and backslashes are not allowed');
  if (reasons.length > 0) {
    throw new Error(`Downloads must be controller upload URLs: ${reasons.join('; ')}`);
  }
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const temporary = `${destination}.${crypto.randomUUID()}.download`;
  const hash = new Bun.CryptoHasher('sha256');
  let size = 0;
  try {
    await mkdir(dirname(destination), { recursive: true });
    const temporaryFile = await open(temporary, 'wx', 0o600);
    await temporaryFile.close();
    const writer = Bun.file(temporary).writer({ highWaterMark: 64 * 1024 });
    const interpolator = templateValues ? createServerConfigInterpolator(templateValues) : undefined;
    try {
      let total: number | undefined, validator: string | undefined;
      const part = async (): Promise<boolean> => {
        const start = size, end = Math.min(MAX_DOWNLOAD - 1, start + DOWNLOAD_RANGE_BYTES - 1);
        const headers: Record<string, string> = { range: `bytes=${start}-${end}`, 'accept-encoding': 'identity' };
        if (validator) headers['if-range'] = validator;
        const response = await fetch(url, { headers, redirect: 'error', signal });
        try {
          const length = response.headers.get('content-length');
          if (length && /^\d+$/.test(length) && BigInt(length) > BigInt(MAX_DOWNLOAD)) {
            throw new Error('Download exceeds 15 GiB limit');
          }
          if (response.status === 416 && start === 0 && response.headers.get('content-range') === 'bytes */0') return true;
          if (![200, 206].includes(response.status) || !response.body) throw new Error(`Download failed: HTTP ${response.status}`);
          let expected: number | undefined;
          if (response.status === 206) {
            const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
            if (!range) throw new Error('Invalid download Content-Range');
            const first = Number(range[1]), last = Number(range[2]), complete = Number(range[3]);
            if (![first, last, complete].every(Number.isSafeInteger) || first !== start || last < first ||
                last > end || last >= complete) throw new Error('Invalid download Content-Range');
            if (complete > MAX_DOWNLOAD) throw new Error('Download exceeds 15 GiB limit');
            if (total !== undefined && total !== complete) throw new Error('Download size changed between ranges');
            total = complete;
            expected = last - first + 1;
          } else {
            if (start !== 0) throw new Error('Download changed or controller stopped honoring HTTP Range requests');
            if (length && /^\d+$/.test(length)) {
              expected = Number(length);
              if (expected > MAX_UNRANGED_DOWNLOAD) throw new Error('Downloads above 256 MiB require controller HTTP Range support');
            }
          }
          if (length && /^\d+$/.test(length) && expected !== undefined && Number(length) !== expected) {
            throw new Error('Download Content-Length does not match range');
          }
          const etag = response.headers.get('etag');
          const currentValidator = etag && !etag.startsWith('W/') ? etag : response.headers.get('last-modified') ?? undefined;
          if (validator && currentValidator !== validator) throw new Error('Download changed between ranges');
          validator = currentValidator;
          let received = 0;
          for await (const chunk of response.body) {
            received += chunk.length;
            if (received > (expected ?? MAX_UNRANGED_DOWNLOAD) || size + chunk.length > MAX_DOWNLOAD) {
              throw new Error('Download exceeds advertised size or HTTP Range budget');
            }
            size += chunk.length;
            hash.update(chunk);
            if (interpolator) {
              const text = interpolator.push(chunk);
              if (text) writer.write(text);
            } else {
              writer.write(chunk);
            }
            await writer.flush();
          }
          if (expected !== undefined && received !== expected) throw new Error('Download ended before advertised size');
          return response.status === 200 || size === total;
        } finally { await response.body?.cancel().catch(() => {}); }
      };
      while (true) {
        const done = await part();
        // Release each bounded response before requesting the next range.
        Bun.gc(true);
        if (done) break;
      }
      if (interpolator) {
        const text = interpolator.finish();
        if (text) writer.write(text);
      }
    } finally { await writer.end(); }
    if (checksum && hash.digest('hex') !== checksum.toLowerCase()) {
      throw new Error('Archive checksum mismatch');
    }
    await rename(temporary, destination);
  } catch (error) {
    try { await rm(temporary, { force: true }); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Download failed and partial-file cleanup failed'); }
    throw error;
  }
}

export async function resolveScriptPath(
  root: string,
  userProfile: string | undefined,
  ...parts: string[]
): Promise<{ root: string; target: string }> {
  const profilePath = /^%USERPROFILE%(?:[\\/](.*))?$/i.exec(parts[0] ?? '');
  if (!profilePath) return { root, target: await confinedPath(root, ...parts) };
  if (process.platform !== 'win32') throw new Error('%USERPROFILE% paths are only supported on Windows');
  if (!userProfile || !isAbsolute(userProfile)) throw new Error('Agent USERPROFILE is unavailable or invalid');
  return {
    root: userProfile,
    target: await confinedPath(userProfile, profilePath[1] ?? '', ...parts.slice(1)),
  };
}

/** ZIP only: preflight every central-directory entry before writing anything. */
export async function extractZip(root: string, source: string, destination: string): Promise<void> {
  const file = await open(source, 'r');
  try {
    const fileSize = (await file.stat()).size;
    if (fileSize > MAX_DOWNLOAD) throw new Error('ZIP exceeds 15 GiB limit');
    const read = async (offset: number, size: number): Promise<Buffer> => {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 ||
          size > MAX_ZIP_METADATA || offset + size > fileSize) throw new Error('Malformed ZIP bounds');
      const bytes = Buffer.alloc(size);
      let position = 0;
      while (position < size) {
        const { bytesRead } = await file.read(bytes, position, size - position, offset + position);
        if (!bytesRead) throw new Error('Truncated ZIP');
        position += bytesRead;
      }
      return bytes;
    };
    const number64 = (bytes: Buffer, offset: number): number => {
      if (offset < 0 || offset + 8 > bytes.length) throw new Error('Malformed ZIP64 field');
      const value = bytes.readBigUInt64LE(offset);
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP64 field exceeds safe integer range');
      return Number(value);
    };
    const tailStart = Math.max(0, fileSize - 65557);
    const tail = await read(tailStart, fileSize - tailStart);
    let end = tail.length - 22;
    while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < 0) throw new Error('Unsupported or malformed ZIP');
    if (tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6)) throw new Error('Multi-disk ZIP unsupported');
    if (end + 22 + tail.readUInt16LE(end + 20) !== tail.length) throw new Error('Malformed ZIP directory bounds');
    let count = tail.readUInt16LE(end + 10);
    let directoryStart = tail.readUInt32LE(end + 16);
    let directorySize = tail.readUInt32LE(end + 12);
    let directoryBoundary = tailStart + end;
    const locatorOffset = directoryBoundary - 20;
    const locator = locatorOffset >= 0 ? await read(locatorOffset, 20) : undefined;
    if (locator?.readUInt32LE(0) === 0x07064b50) {
      if (locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) !== 1) throw new Error('Multi-disk ZIP unsupported');
      const recordOffset = number64(locator, 8);
      const record = await read(recordOffset, 56);
      const recordSize = number64(record, 4);
      if (record.readUInt32LE(0) !== 0x06064b50 || recordSize < 44 || recordSize > MAX_ZIP_METADATA ||
          recordOffset + 12 + recordSize !== locatorOffset) throw new Error('Malformed ZIP64 directory bounds');
      if (record.readUInt32LE(16) || record.readUInt32LE(20)) throw new Error('Multi-disk ZIP unsupported');
      const zip64Count = number64(record, 32);
      const zip64Size = number64(record, 40);
      const zip64Start = number64(record, 48);
      if (number64(record, 24) !== zip64Count ||
          (count !== 0xffff && count !== zip64Count) ||
          (tail.readUInt16LE(end + 8) !== 0xffff && tail.readUInt16LE(end + 8) !== zip64Count) ||
          (directorySize !== 0xffffffff && directorySize !== zip64Size) ||
          (directoryStart !== 0xffffffff && directoryStart !== zip64Start)) throw new Error('Inconsistent ZIP64 directory');
      count = zip64Count; directorySize = zip64Size; directoryStart = zip64Start;
      directoryBoundary = recordOffset;
    } else if (count === 0xffff || directorySize === 0xffffffff || directoryStart === 0xffffffff) {
      throw new Error('Missing ZIP64 directory');
    } else if (tail.readUInt16LE(end + 8) !== count) {
      throw new Error('Malformed ZIP directory bounds');
    }
    if (directorySize > MAX_ZIP_METADATA) throw new Error('ZIP metadata exceeds 16 MiB limit');
    if (directoryStart + directorySize !== directoryBoundary || count > Math.floor(directorySize / 46)) {
      throw new Error('Malformed ZIP directory bounds');
    }
    const bytes = await read(directoryStart, directorySize);
    const directoryEnd = bytes.length;
    let cursor = 0, total = 0;
    type Entry = { name: string; path: string; offset: number; start: number; size: number; expanded: number; method: number; flags: number; kind: 'file' | 'directory' | 'alias'; mode: number; target?: Entry };
    const entries: Entry[] = [];
    const index = new Map<string, Entry>();
    const windowsNames = new Map<string, string>();
    const fail = (name: string, reason: string): never => { throw new Error(`Unsafe or unsupported ZIP entry ${JSON.stringify(name.slice(0, 160))}: ${reason}`); };
    for (let i = 0; i < count; i++) {
      if (cursor + 46 > directoryEnd || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Malformed ZIP directory');
      const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10);
      let size = bytes.readUInt32LE(cursor + 20), expanded = bytes.readUInt32LE(cursor + 24);
      const nameLength = bytes.readUInt16LE(cursor + 28), extra = bytes.readUInt16LE(cursor + 30), comment = bytes.readUInt16LE(cursor + 32);
      const mode = bytes.readUInt32LE(cursor + 38) >>> 16;
      let offset = bytes.readUInt32LE(cursor + 42);
      let disk = bytes.readUInt16LE(cursor + 34);
      const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
      const type = mode & 0xf000;
      let zip64 = false;
      for (let position = cursor + 46 + nameLength; position < cursor + 46 + nameLength + extra;) {
        const extraEnd = cursor + 46 + nameLength + extra;
        if (position + 4 > extraEnd || extraEnd > directoryEnd) fail(name, 'malformed extra field');
        const tag = bytes.readUInt16LE(position), length = bytes.readUInt16LE(position + 2);
        if (position + 4 + length > extraEnd) fail(name, 'malformed extra field');
        if (tag === 1) {
          if (zip64) fail(name, 'duplicate ZIP64 extra field');
          zip64 = true;
          const data = bytes.subarray(position + 4, position + 4 + length);
          let field = 0;
          if (expanded === 0xffffffff) { expanded = number64(data, field); field += 8; }
          if (size === 0xffffffff) { size = number64(data, field); field += 8; }
          if (offset === 0xffffffff) { offset = number64(data, field); field += 8; }
          if (disk === 0xffff) {
            if (field + 4 > data.length) fail(name, 'malformed ZIP64 disk field');
            disk = data.readUInt32LE(field);
          }
        }
        position += 4 + length;
      }
      if (cursor + 46 + nameLength + extra + comment > directoryEnd || !name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || name.includes(':') || name.split('/').includes('..') ||
          ![0, 0x4000, 0x8000, 0xa000].includes(type) ||
          flags & 0x41 || ![0, 8].includes(method) || disk !== 0 ||
          (!zip64 && (size === 0xffffffff || expanded === 0xffffffff || offset === 0xffffffff))) {
        fail(name, 'invalid path, entry type, flags, or compression');
      }
      const directory = name.endsWith('/');
      if (process.platform === 'win32') {
        validateWindowsRelativePath(name);
        const parts = name.replace(/\/$/, '').split('/');
        for (let depth = 1; depth <= parts.length; depth++) {
          const original = parts.slice(0, depth).join('/');
          const key = original.toLowerCase();
          if (windowsNames.has(key) && windowsNames.get(key) !== original) fail(name, 'case-insensitive ZIP collision');
          windowsNames.set(key, original);
        }
      }
      if ((type === 0x4000 && !directory) || (directory && type !== 0 && type !== 0x4000) || ((bytes.readUInt32LE(cursor + 38) & 0x10) && !directory)) fail(name, 'inconsistent directory metadata');
      total += expanded;
      if (total > MAX_EXPANDED || expanded > MAX_DOWNLOAD) fail(name, 'ZIP expanded size limit exceeded (15 GiB per file, 30 GiB total)');
      if (type === 0xa000 && expanded > 64 * 1024) fail(name, 'alias target exceeds 64 KiB limit');
      const path = await confinedPath(root, destination, name);
      const archivePath = resolve(source);
      if (process.platform === 'win32' ? path.toLowerCase() === archivePath.toLowerCase() : path === archivePath) {
        fail(name, 'entry cannot overwrite the source archive');
      }
      if (index.has(path)) fail(name, 'Duplicate ZIP path');
      const entry: Entry = { name, path, offset, start: 0, size, expanded, method, flags, kind: directory ? 'directory' : type === 0xa000 ? 'alias' : 'file', mode };
      index.set(path, entry);
      entries.push(entry);
      cursor += 46 + nameLength + extra + comment;
    }
    if (cursor !== directoryEnd) throw new Error('Malformed ZIP directory length');
    // Resolve the complete namespace first, independent of central-directory order.
    for (const entry of entries) {
      for (let parent = dirname(entry.path); parent !== dirname(parent); parent = dirname(parent)) {
        const ancestor = index.get(parent);
        if (ancestor && ancestor.kind !== 'directory') fail(entry.name, 'file or alias is an ancestor');
      }
    }
    const localOrder = [...entries].sort((a, b) => a.offset - b.offset);
    for (let i = 0; i < localOrder.length; i++) {
      const entry = localOrder[i]!;
      const at = entry.offset;
      const boundary = localOrder[i + 1]?.offset ?? directoryStart;
      if (at + 30 > boundary || boundary > directoryStart) fail(entry.name, 'malformed ZIP local header bounds');
      const header = await read(at, 30);
      if (header.readUInt32LE(0) !== 0x04034b50) fail(entry.name, 'malformed ZIP local header bounds');
      const start = at + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      if (start + entry.size > boundary || header.readUInt16LE(6) !== entry.flags || header.readUInt16LE(8) !== entry.method ||
          (await read(at + 30, header.readUInt16LE(26))).toString('utf8') !== entry.name) fail(entry.name, 'inconsistent or truncated ZIP local entry');
      entry.start = start;
    }
    const signal = AbortSignal.timeout(60 * 60 * 1000);
    // Stream bounded ranges from the shared handle without adding a close listener for every entry.
    const readEntry = async function* (entry: Entry) {
      for (let offset = 0; offset < entry.size; offset += 64 * 1024) {
        signal.throwIfAborted();
        yield await read(entry.start + offset, Math.min(64 * 1024, entry.size - offset));
      }
    };
    const consume = async (entry: Entry, output?: Writable, collect = false): Promise<Buffer> => {
      const chunks: Buffer[] = [];
      let expanded = 0, collected = 0;
      try {
        const input = Readable.from(readEntry(entry), { objectMode: false });
        const validate = async function* (data: AsyncIterable<Buffer>) {
          for await (const chunk of data) {
            expanded += chunk.length;
            if (expanded > entry.expanded || expanded > MAX_DOWNLOAD) fail(entry.name, 'ZIP expanded size mismatch');
            if (collect) chunks.push(chunk);
            yield chunk;
            collected += chunk.length;
            if (collected >= STREAM_COLLECTION_BYTES) { Bun.gc(true); collected = 0; }
          }
          if (expanded !== entry.expanded) fail(entry.name, 'ZIP size mismatch');
        };
        const sink = output ?? new Writable({ write(_chunk, _encoding, callback) { callback(); } });
        if (entry.method === 8) await pipeline(input, createInflateRaw(), validate, sink, { signal });
        else await pipeline(input, validate, sink, { signal });
        return Buffer.concat(chunks);
      } catch (error) {
        throw new Error(`ZIP entry ${JSON.stringify(entry.name.slice(0, 160))} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    };
    // Resolve bounded alias payloads before inflating large regular entries.
    for (const entry of entries) {
      if (entry.kind !== 'alias') continue;
      const data = await consume(entry, undefined, true);
      let target = '';
      try { target = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); }
      catch { fail(entry.name, 'alias target is not valid UTF-8'); }
      if (!target || target === '.' || target === '..' || /[\\/:\0]/.test(target)) fail(entry.name, 'alias target must be a sibling basename');
      if (process.platform === 'win32') validateWindowsRelativePath(target);
      const original = index.get(resolve(dirname(entry.path), target));
      if (!original || original.kind !== 'file') return fail(entry.name, 'alias target must be a direct regular archive entry');
      entry.target = original;
      total += original.expanded;
      if (total > MAX_EXPANDED) fail(entry.name, 'ZIP expanded size limit exceeded by alias copies');
    }
    // Validate even directory payloads before creating a single output path.
    for (const entry of entries) if (entry.kind !== 'alias') await consume(entry);
    for (const entry of entries) {
      await confinedPath(root, entry.path);
      if (entry.kind === 'directory') { await mkdir(entry.path, { recursive: true }); continue; }
      const original = entry.target ?? entry;
      await mkdir(dirname(entry.path), { recursive: true });
      await confinedPath(root, entry.path);
      await consume(original, createWriteStream(entry.path, { mode: 0o600 }));
      if (original.mode & 0o111) await chmod(entry.path, 0o700);
    }
  } finally { await file.close(); }
}

export function createFileRuntime(
  root: string,
  controller: string,
  userProfile?: string,
  serverConfigTemplateValues?: ServerConfigTemplateValues,
) {
  const resolvePath = (...parts: string[]) => resolveScriptPath(root, userProfile, ...parts);
  const path = async (...parts: string[]) => (await resolvePath(...parts)).target;
  const write = async (p: string, n: string, content: string | Buffer) => {
    const target = await path(p, n); await mkdir(dirname(target), { recursive: true }); await Bun.write(target, content);
  };
  const copy = async (p: string, n: string, d: string, name: string, folder: boolean) => {
    const from = await path(p, n), to = await path(d, name);
    // cp must never follow hidden symlinks inside a directory tree.
    if (folder) throw new Error('copyFolder is unsupported: recursive symlink-safe copy not implemented');
    await mkdir(dirname(to), { recursive: true }); await copyFile(from, to);
  };
  const move = async (p: string, n: string, d: string, name: string) => {
    const from = await resolvePath(p, n), to = await resolvePath(d, name);
    if (!relative(from.root, from.target) || !relative(to.root, to.target)) throw new Error('Cannot move root');
    await rename(from.target, to.target);
  };
  return {
    createFolder: async (p: string, n: string) => mkdir(await path(p, n), { recursive: true }),
    createFile: (p: string, n: string, lines: string[]) => write(p, n, lines.join('\n')),
    appendFile: async (p: string, n: string, lines: string[]) => {
      const target = await path(p, n); const file = Bun.file(target);
      await write(p, n, (await file.exists() ? await file.text() : '') + lines.join('\n'));
    },
    removeFile: async (p: string, n: string) => { const result = await resolvePath(p, n); if (!relative(result.root, result.target)) throw new Error('Cannot remove root'); await rm(result.target, { force: true }); },
    removeFolder: async (p: string, n: string) => { const result = await resolvePath(p, n); if (!relative(result.root, result.target)) throw new Error('Cannot remove root'); await rm(result.target, { recursive: true, force: true }); },
    copyFile: (p: string, n: string, d: string, name: string) => copy(p, n, d, name, false),
    copyFolder: (p: string, n: string, d: string, name: string) => copy(p, n, d, name, true),
    moveFile: move,
    moveFolder: move,
    findReplaceInFile: async (p: string, n: string, find: string, replacement: string) => {
      const target = await path(p, n);
      await Bun.write(target, (await Bun.file(target).text()).split(find).join(replacement));
    },
    toUtf16LE: (text: string) => Buffer.from(text, 'utf16le').toString('hex'),
    toANSI: (text: string) => Buffer.from(text, 'latin1').toString('hex'),
    hexToBytes: (hex: string): Uint8Array => {
      if (typeof hex !== 'string' || !/^(?:[a-f\d]{2})*$/i.test(hex)) throw new Error('Invalid hexadecimal data');
      return Uint8Array.from(Buffer.from(hex, 'hex'));
    },
    signBytes: async (bytes: string | Uint8Array, options: { algorithm: string; keyHex: string }) => {
      if (options?.algorithm !== 'HMAC-SHA1') throw new Error('Unsupported signing algorithm');
      if (typeof options.keyHex !== 'string' || !/^(?:[a-f\d]{2})*$/i.test(options.keyHex)) throw new Error('Invalid hexadecimal signing key');
      if (typeof bytes === 'string' && !/^(?:[a-f\d]{2})*$/i.test(bytes)) throw new Error('Invalid hexadecimal signing data');
      if (typeof bytes !== 'string' && !(bytes instanceof Uint8Array)) throw new Error('Invalid signing data');
      return createHmac('sha1', Buffer.from(options.keyHex, 'hex'))
        .update(typeof bytes === 'string' ? Buffer.from(bytes, 'hex') : bytes).digest('hex');
    },
    createHexFile: async (p: string, n: string, size: number, sections: {address: string; data: string}[]) => {
      if (!Number.isInteger(size) || size < 0 || size > 16 * 1024 * 1024) throw new Error('Invalid hex buffer size');
      const buffer = Buffer.alloc(size);
      for (const section of sections) {
        const offset = Number(section.address), hex = section.data.replace(/\s/g, '');
        if (!Number.isInteger(offset) || offset < 0 || !/^(?:[a-f\d]{2})*$/i.test(hex) || offset + hex.length / 2 > size) throw new Error('Invalid hex section');
        Buffer.from(hex, 'hex').copy(buffer, offset);
      }
      await write(p, n, buffer);
    },
    downloadServerConfig: async (_name: string, p: string, n: string, url: string) =>
      downloadControllerFile(controller, url, await path(p, n), 'upload', undefined, serverConfigTemplateValues),
    extractArchive: async (p: string, n: string, d: string) => {
      const destination = await resolvePath(d);
      await extractZip(destination.root, await path(p, n), destination.target);
    },
  };
}
