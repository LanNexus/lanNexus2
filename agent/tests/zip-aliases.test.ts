import { afterEach, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { extractZip } from '../src/core/script-runtime';

type Entry = { name: string; data?: string | Buffer; mode?: number; brokenLocalHeader?: boolean };
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

// Small, valid stored ZIPs with independently controllable Unix entry types.
function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name), data = Buffer.from(entry.data ?? '');
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(entry.brokenLocalHeader ? 0 : 0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.mode ?? 0o100644) * 0x10000) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const table = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(table.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, table, end]);
}

function alias(name: string, data: string | Buffer): Entry {
  return { name, data, mode: 0o120777 };
}

async function fixture(entries: Entry[]) {
  const root = await mkdtemp(join(tmpdir(), 'zip-aliases-'));
  roots.push(root);
  const source = join(root, 'archive.zip'), destination = join(root, 'install');
  await Bun.write(source, zip(entries));
  return { root, source, destination };
}

async function rejectsWithoutWrites(entries: Entry[]) {
  const context = await fixture([{ name: 'sentinel', data: 'must not overwrite' }, ...entries]);
  await mkdir(context.destination);
  await Bun.write(join(context.destination, 'sentinel'), 'original');
  await expect(extractZip(context.root, context.source, context.destination)).rejects.toThrow();
  expect(await readdir(context.destination)).toEqual(['sentinel']);
  expect(await Bun.file(join(context.destination, 'sentinel')).text()).toBe('original');
}

test('a UTF-8 sibling alias preceding its target becomes an independent regular file', async () => {
  const context = await fixture([
    alias('lib/compat.so', 'bibliothèque.so.1'),
    { name: 'lib/bibliothèque.so.1', data: Buffer.from([0, 255, 1, 128]), mode: 0o100755 },
  ]);
  await extractZip(context.root, context.source, context.destination);
  const copy = join(context.destination, 'lib/compat.so');
  expect((await lstat(copy)).isFile()).toBe(true);
  expect((await lstat(copy)).isSymbolicLink()).toBe(false);
  expect(Buffer.from(await Bun.file(copy).arrayBuffer())).toEqual(Buffer.from([0, 255, 1, 128]));
  await Bun.write(join(context.destination, 'lib/bibliothèque.so.1'), 'changed');
  expect(Buffer.from(await Bun.file(copy).arrayBuffer())).toEqual(Buffer.from([0, 255, 1, 128]));
});

test('an alias cannot resolve to a pre-existing filesystem file absent from the ZIP', async () => {
  const context = await fixture([alias('compat.so', 'existing.so')]);
  await mkdir(context.destination);
  await Bun.write(join(context.destination, 'existing.so'), 'outside archive');
  await expect(extractZip(context.root, context.source, context.destination)).rejects.toThrow();
  expect(await readdir(context.destination)).toEqual(['existing.so']);
  expect(await Bun.file(join(context.destination, 'existing.so')).text()).toBe('outside archive');
});

for (const [label, payload] of [
  ['empty', ''], ['dot', '.'], ['dot-dot', '..'], ['forward slash', 'dir/target'],
  ['backslash', 'dir\\target'], ['colon', 'C:target'], ['NUL', 'target\0'],
  ['overlong UTF-8', Buffer.from([0xc0, 0xaf])],
  ['truncated UTF-8', Buffer.from([0xe2, 0x82])],
  ['UTF-8 surrogate', Buffer.from([0xed, 0xa0, 0x80])],
] as const) {
  test(`rejects ${label} alias payloads before touching the destination`, async () => {
    await rejectsWithoutWrites([alias('compat.so', payload), { name: 'target', data: 'library' }]);
  });
}

test('invalid UTF-8 does not silently resolve to a replacement-character filename', async () => {
  await rejectsWithoutWrites([
    alias('compat.so', Buffer.from([0xff])),
    { name: '\ufffd', data: 'must not be copied' },
  ]);
});

for (const [label, entries] of [
  ['missing target', [alias('compat.so', 'absent')]],
  ['alias chain', [alias('compat.so', 'middle.so'), alias('middle.so', 'target.so'), { name: 'target.so', data: 'library' }]],
  ['self-reference', [alias('compat.so', 'compat.so')]],
  ['cycle', [alias('compat.so', 'other.so'), alias('other.so', 'compat.so')]],
  ['directory target', [alias('compat.so', 'target'), { name: 'target/', mode: 0o040755 }]],
  ['Unix directory target without trailing slash', [alias('compat.so', 'target'), { name: 'target', mode: 0o040755 }]],
  ['symlink mode with trailing slash', [alias('compat.so/', 'target'), { name: 'target', data: 'library' }]],
  ['different-parent target', [alias('lib/compat.so', 'target.so'), { name: 'target.so', data: 'library' }]],
  ['normalized duplicate', [alias('lib/compat.so', 'target.so'), { name: 'lib/./compat.so', data: 'collision' }, { name: 'lib/target.so', data: 'library' }]],
  ['alias as ancestor', [alias('lib', 'target'), { name: 'lib/child', data: 'collision' }, { name: 'target', data: 'library' }]],
  ['regular file as ancestor', [{ name: 'lib', data: 'collision' }, alias('lib/compat.so', 'target.so'), { name: 'lib/target.so', data: 'library' }]],
] satisfies Array<[string, Entry[]]>) {
  test(`rejects ${label} before any writes`, async () => { await rejectsWithoutWrites(entries); });
}

test('a malformed later local header leaves existing destination contents untouched', async () => {
  await rejectsWithoutWrites([
    { name: 'early.txt', data: 'must not appear' },
    { name: 'later.txt', data: 'invalid header', brokenLocalHeader: true },
  ]);
});

test('an alias target with a malformed later local header is rejected before writing', async () => {
  await rejectsWithoutWrites([
    alias('compat.so', 'target.so'),
    { name: 'target.so', data: 'invalid header', brokenLocalHeader: true },
  ]);
});

test('existing filesystem symlinks remain blocked even when the ZIP has a valid sibling target', async () => {
  const context = await fixture([alias('compat.so', 'target.so'), { name: 'target.so', data: 'library' }]);
  await mkdir(context.destination);
  const outside = join(context.root, 'outside');
  await Bun.write(outside, 'original');
  await symlink(outside, join(context.destination, 'compat.so'));
  await expect(extractZip(context.root, context.source, context.destination)).rejects.toThrow();
  expect(await Bun.file(outside).text()).toBe('original');
  expect((await lstat(join(context.destination, 'compat.so'))).isSymbolicLink()).toBe(true);
  expect(await Bun.file(join(context.destination, 'target.so')).exists()).toBe(false);
});
