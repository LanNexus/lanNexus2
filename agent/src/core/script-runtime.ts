import { lstat, mkdir, rm, rename, copyFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute, dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { windowsHelper } from './platform';

const MAX_DOWNLOAD = 256 * 1024 * 1024;
const MAX_EXPANDED = 512 * 1024 * 1024;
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
  if (process.platform === 'win32' && spawnSync(windowsHelper, ['--check-path', target], { windowsHide: true }).status !== 0) throw new Error('Unsafe Windows reparse path');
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
  const url = new URL(source, controller);
  if (url.origin !== new URL(controller).origin || url.username || url.password || url.search || url.hash ||
      !/^\/uploads\/(?:games|servers)\//.test(url.pathname) || /%|\\/.test(url.pathname)) {
    throw new Error('Downloads must be controller upload URLs');
  }
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new Error(`Download failed: HTTP ${response.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_DOWNLOAD) throw new Error('Download exceeds 256 MiB limit');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (checksum && new Bun.CryptoHasher('sha256').update(bytes).digest('hex') !== checksum.toLowerCase()) {
      throw new Error('Archive checksum mismatch');
    }
    await mkdir(dirname(destination), { recursive: true });
    await Bun.write(destination, bytes);
  } catch (error) { await response.body.cancel().catch(() => {}); throw error; }
}

/** ZIP only: preflight every central-directory entry before writing anything. */
export async function extractZip(root: string, source: string, destination: string): Promise<void> {
  const file = Bun.file(source);
  if (file.size > MAX_DOWNLOAD) throw new Error('ZIP exceeds 256 MiB limit');
  const bytes = Buffer.from(await file.arrayBuffer());
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || end < bytes.length - 65557 || bytes.readUInt32LE(end) !== 0x06054b50) throw new Error('Unsupported or malformed ZIP');
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6)) throw new Error('Multi-disk ZIP unsupported');
  const count = bytes.readUInt16LE(end + 10);
  if (count > 1000 || count === 65535) throw new Error('ZIP entry limit exceeded');
  const directoryStart = bytes.readUInt32LE(end + 16);
  const directoryEnd = directoryStart + bytes.readUInt32LE(end + 12);
  if (directoryEnd !== end || bytes.readUInt16LE(end + 8) !== count || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) throw new Error('Malformed ZIP directory bounds');
  let cursor = directoryStart, total = 0;
  type Entry = { name: string; path: string; offset: number; start: number; size: number; expanded: number; method: number; flags: number; kind: 'file' | 'directory' | 'alias'; mode: number; target?: Entry };
  const entries: Entry[] = [];
  const index = new Map<string, Entry>();
  const windowsNames = new Map<string, string>();
  const fail = (name: string, reason: string): never => { throw new Error(`Unsafe or unsupported ZIP entry ${JSON.stringify(name.slice(0, 160))}: ${reason}`); };
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > directoryEnd || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Malformed ZIP directory');
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10);
    const size = bytes.readUInt32LE(cursor + 20), expanded = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28), extra = bytes.readUInt16LE(cursor + 30), comment = bytes.readUInt16LE(cursor + 32);
    const mode = bytes.readUInt32LE(cursor + 38) >>> 16;
    const offset = bytes.readUInt32LE(cursor + 42);
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    const type = mode & 0xf000;
    if (cursor + 46 + nameLength + extra + comment > directoryEnd || !name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || name.includes(':') || name.split('/').includes('..') ||
        ![0, 0x4000, 0x8000, 0xa000].includes(type) ||
        flags & 1 || ![0, 8].includes(method) || size === 0xffffffff || expanded === 0xffffffff || offset === 0xffffffff) {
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
    if (total > MAX_EXPANDED || expanded > 128 * 1024 * 1024) fail(name, 'ZIP expanded size limit exceeded');
    const path = await confinedPath(root, destination, name);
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
    if (at + 30 > boundary || boundary > directoryStart || bytes.readUInt32LE(at) !== 0x04034b50) fail(entry.name, 'malformed ZIP local header bounds');
    const start = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
    if (start + entry.size > boundary || bytes.readUInt16LE(at + 6) !== entry.flags || bytes.readUInt16LE(at + 8) !== entry.method ||
        bytes.subarray(at + 30, at + 30 + bytes.readUInt16LE(at + 26)).toString('utf8') !== entry.name) fail(entry.name, 'inconsistent or truncated ZIP local entry');
    entry.start = start;
  }
  const inflate = (entry: Entry): Buffer => {
    try {
      const compressed = bytes.subarray(entry.start, entry.start + entry.size);
      const data = entry.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.expanded) });
      if (data.length !== entry.expanded) fail(entry.name, 'ZIP size mismatch');
      return data;
    } catch { return fail(entry.name, 'invalid ZIP payload or expanded size mismatch'); }
  };
  // Validate even directory/alias payloads before creating a single output path.
  for (const entry of entries) {
    const data = inflate(entry);
    if (entry.kind !== 'alias') continue;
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
  for (const entry of entries) {
    await confinedPath(root, entry.path);
    if (entry.kind === 'directory') { await mkdir(entry.path, { recursive: true }); continue; }
    const original = entry.target ?? entry;
    const data = inflate(original);
    await mkdir(dirname(entry.path), { recursive: true });
    await confinedPath(root, entry.path);
    await Bun.write(entry.path, data);
    if (original.mode & 0o111) await import('node:fs/promises').then(fs => fs.chmod(entry.path, 0o700));
  }
}

export function createFileRuntime(root: string, controller: string) {
  const path = (...parts: string[]) => confinedPath(root, ...parts);
  const write = async (p: string, n: string, content: string | Buffer) => {
    const target = await path(p, n); await mkdir(dirname(target), { recursive: true }); await Bun.write(target, content);
  };
  const copy = async (p: string, n: string, d: string, name: string, folder: boolean) => {
    const from = await path(p, n), to = await path(d, name);
    // cp must never follow hidden symlinks inside a directory tree.
    if (folder) throw new Error('copyFolder is unsupported: recursive symlink-safe copy not implemented');
    await mkdir(dirname(to), { recursive: true }); await copyFile(from, to);
  };
  return {
    createFolder: async (p: string, n: string) => mkdir(await path(p, n), { recursive: true }),
    createFile: (p: string, n: string, lines: string[]) => write(p, n, lines.join('\n')),
    appendFile: async (p: string, n: string, lines: string[]) => {
      const target = await path(p, n); const file = Bun.file(target);
      await write(p, n, (await file.exists() ? await file.text() : '') + lines.join('\n'));
    },
    removeFile: async (p: string, n: string) => { const target = await path(p, n); if (target === root) throw new Error('Cannot remove root'); await rm(target, { force: true }); },
    removeFolder: async (p: string, n: string) => { const target = await path(p, n); if (target === root) throw new Error('Cannot remove root'); await rm(target, { recursive: true, force: true }); },
    copyFile: (p: string, n: string, d: string, name: string) => copy(p, n, d, name, false),
    copyFolder: (p: string, n: string, d: string, name: string) => copy(p, n, d, name, true),
    moveFile: async (p: string, n: string, d: string, name: string) => rename(await path(p, n), await path(d, name)),
    moveFolder: async (p: string, n: string, d: string, name: string) => { if (await path(p, n) === root) throw new Error('Cannot move root'); return rename(await path(p, n), await path(d, name)); },
    findReplaceInFile: async (p: string, n: string, find: string, replacement: string) => write(p, n, (await Bun.file(await path(p, n)).text()).split(find).join(replacement)),
    toUtf16LE: (text: string) => Buffer.from(text, 'utf16le').toString('hex'),
    toANSI: (text: string) => Buffer.from(text, 'latin1').toString('hex'),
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
    downloadServerConfig: async (_name: string, p: string, n: string, url: string) => downloadUpload(controller, url, await path(p, n)),
    extractArchive: async (p: string, n: string, d: string) => extractZip(root, await path(p, n), await path(d)),
  };
}
