import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';
import { bufferZip } from '@/shared/utils/zip-export.test-helper';
import { writeZip } from '@/shared/utils/zip-export';
import { readZip, type ZipLimits } from '@/shared/utils/zip-reader';

const limits: ZipLimits = { maxEntryBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024, maxEntries: 20 };
const directories: string[] = [];
async function tempFile(name = 'input.zip') {
  const directory = await mkdtemp('/tmp/opencode/server-streaming-zip-');
  directories.push(directory);
  return path.join(directory, name);
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

// Allows duplicates independently of production plan validation, and forces
// ZIP64 EOCD even for tiny adversarial fixtures. No massive regular fixtures.
async function rawZip(entries: Array<[string, Buffer]>, compress = false) {
  const file = await tempFile();
  const zip = new yazl.ZipFile();
  const writing = pipeline(zip.outputStream, createWriteStream(file));
  for (const [name, data] of entries) zip.addBuffer(data, name, { compress });
  zip.end({ forceZip64Format: true, comment: '' });
  await writing;
  return file;
}

describe('streaming ZIP helpers', () => {
  it('round-trips disk-backed binary content with a SHA-256 checksum and private output mode', async () => {
    const input = await tempFile('source.bin');
    const content = Buffer.from([0, 255, 13, 10, 128]);
    await Bun.write(input, content);
    const archive = await tempFile();
    await writeZip({ filename: 'export.zip', entries: [
      { name: 'game-server.json', data: Buffer.from('{}') },
      { name: 'configs/binary.cfg', path: input },
    ] }, createWriteStream(archive));
    const output = path.join(path.dirname(archive), 'output.cfg');
    const visited: string[] = [];
    await readZip(archive, limits, async source => {
      visited.push(source.entry.fileName);
      if (source.entry.fileName === 'game-server.json') {
        expect(await source.readSmall(2)).toEqual(Buffer.from('{}'));
      } else {
        expect(await source.extract(output)).toEqual({
          size: content.length, checksum: createHash('sha256').update(content).digest('hex'),
        });
      }
    });
    expect(visited).toEqual(['game-server.json', 'configs/binary.cfg']);
    expect(Buffer.from(await Bun.file(output).arrayBuffer())).toEqual(content);
    expect((await stat(output)).mode & 0o777).toBe(0o600);
  });

  it('rejects duplicate ignored ZIP64 entries, not just duplicate selected metadata', async () => {
    const file = await rawZip([['ignored.bin', Buffer.from('a')], ['ignored.bin', Buffer.from('b')]]);
    await expect(readZip(file, limits, async () => {})).rejects.toThrow();
  });

  it.each(['../xx.txt', '/root.txt', 'C:/xx.txt', 'a\\bad.txt'])('rejects unsafe ignored ZIP64 filename %s', async unsafe => {
    const file = await rawZip([['safe1.txt', Buffer.from('x')]]);
    const bytes = Buffer.from(await Bun.file(file).arrayBuffer());
    // Rewrite both local and central names without shifting any ZIP64 offsets.
    let offset = bytes.indexOf('safe1.txt');
    while (offset !== -1) {
      bytes.write(unsafe, offset, 'utf8');
      offset = bytes.indexOf('safe1.txt', offset + 9);
    }
    await Bun.write(file, bytes);
    await expect(readZip(file, limits, async () => {})).rejects.toThrow();
  });

  it('charges ignored payload bytes and records to the same extraction budget', async () => {
    const file = await rawZip([['ignored.bin', Buffer.alloc(8)], ['manifest.json', Buffer.from('{}')]]);
    await expect(readZip(file, { ...limits, maxTotalBytes: 9 }, async () => {})).rejects.toThrow();
    await expect(readZip(file, { ...limits, maxEntries: 1 }, async () => {})).rejects.toThrow();
    await readZip(file, { ...limits, maxEntryBytes: 8, maxTotalBytes: 10, maxEntries: 2 }, async () => {});
  });

  it('rejects actual inflated bytes exceeding a forged small declared size, even for ignored content', async () => {
    const file = await rawZip([['ignored.bin', Buffer.alloc(256 * 1024)]], true);
    const bytes = Buffer.from(await Bun.file(file).arrayBuffer());
    const directory = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(directory).toBeGreaterThan(0);
    bytes.writeUInt32LE(1, directory + 24);
    await Bun.write(file, bytes);
    await expect(readZip(file, { ...limits, maxEntryBytes: 1024 }, async () => {})).rejects.toThrow();
  });

  it('does not overwrite an existing extraction destination', async () => {
    const file = await rawZip([['config.cfg', Buffer.from('replacement')]]);
    const output = path.join(path.dirname(file), 'existing.cfg');
    await Bun.write(output, 'original');
    await expect(readZip(file, limits, async source => { await source.extract(output); })).rejects.toThrow();
    expect(await Bun.file(output).text()).toBe('original');
  });

  it('rejects metadata one byte over its readSmall cap without creating extraction output', async () => {
    const file = await rawZip([['manifest.json', Buffer.from('12345')]]);
    await expect(readZip(file, limits, async source => { await source.readSmall(4); })).rejects.toThrow();
    await readZip(file, limits, async source => { expect(await source.readSmall(5)).toEqual(Buffer.from('12345')); });
  });

  it('rejects a pre-aborted extraction before visiting any entries', async () => {
    const file = await rawZip([['config.cfg', Buffer.from('data')]]);
    const controller = new AbortController();
    controller.abort(new Error('cancelled by test'));
    let visits = 0;
    await expect(readZip(file, { ...limits, signal: controller.signal }, async () => { visits++; })).rejects.toThrow();
    expect(visits).toBe(0);
  });

  it('stops visiting and creating output files after cancellation between extracted entries', async () => {
    const file = await rawZip([['first.cfg', Buffer.from('first')], ['second.cfg', Buffer.from('second')]]);
    const controller = new AbortController();
    const visited: string[] = [];
    await expect(readZip(file, { ...limits, signal: controller.signal }, async source => {
      visited.push(source.entry.fileName);
      await source.extract(path.join(path.dirname(file), source.entry.fileName));
      controller.abort(new Error('client disconnected'));
    })).rejects.toThrow();
    expect(visited).toEqual(['first.cfg']);
    expect(await Bun.file(path.join(path.dirname(file), 'second.cfg')).exists()).toBe(false);
    // Successfully extracted files belong to the caller; readZip must not delete
    // them on cancellation. Import orchestration owns transaction-wide cleanup.
    expect(await Bun.file(path.join(path.dirname(file), 'first.cfg')).text()).toBe('first');
  });

  it('enforces the serialized ZIP byte cap including headers and ZIP64 trailers', async () => {
    const plan = { filename: 'test.zip', entries: [{ name: 'manifest.json', data: Buffer.from('{}') }] };
    const { buffer } = await bufferZip(plan);
    let accepted = 0;
    await writeZip(plan, new Writable({ write(chunk, _encoding, callback) { accepted += chunk.length; callback(); } }), buffer.length);
    expect(accepted).toBe(buffer.length);
    const rejected = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
    await expect(writeZip(plan, rejected, buffer.length - 1)).rejects.toThrow();
    expect(rejected.destroyed).toBe(true);
  });

  it('destroys the output when the consumer aborts after its first ZIP chunk', async () => {
    const controller = new AbortController();
    let writes = 0;
    const output = new Writable({ write(_chunk, _encoding, callback) {
      writes++;
      controller.abort(new Error('consumer disconnected'));
      callback();
    } });
    await expect(writeZip({ filename: 'test.zip', entries: [
      { name: 'manifest.json', data: Buffer.alloc(128 * 1024) },
    ] }, output, Infinity, controller.signal)).rejects.toThrow();
    expect(writes).toBeGreaterThan(0);
    expect(output.destroyed).toBe(true);
  });
});
