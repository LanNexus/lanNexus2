import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, open, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createDeflateRaw } from 'node:zlib';
import { downloadUpload, extractZip, MAX_DOWNLOAD, MAX_ZIP_METADATA } from '../src/core/script-runtime';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function temporary() {
  const root = await mkdtemp(join(tmpdir(), 'agent-large-archive-'));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return root;
}

function controller(fetch: (request: Request) => Response) {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch });
  cleanups.push(async () => { server.stop(true); });
  return `http://127.0.0.1:${server.port}`;
}

async function fileController(source: string) {
  if (process.platform !== 'win32') {
    // Mirror the controller's static upload service: honor HTTP Range so the
    // implementation never has to buffer a multi-gigabyte response.
    const file = Bun.file(source);
    const size = file.size;
    const etag = '"fixture"';
    return controller(request => {
      if (new URL(request.url).pathname.endsWith('checksum.zip')) return new Response('bad checksum');
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '');
      if (!range) return new Response(file, { headers: { 'accept-ranges': 'bytes', etag } });
      const start = Number(range[1]);
      const end = Math.min(Number(range[2]), size - 1);
      if (start > end || start >= size) {
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
      }
      return new Response(file.slice(start, end + 1), {
        status: 206,
        headers: {
          'content-range': `bytes ${start}-${end}/${size}`,
          'content-length': String(end - start + 1),
          'accept-ranges': 'bytes',
          etag,
        },
      });
    });
  }
  // Bun 1.3 on Windows buffers HTTP fixture responses; isolate the bounded peer.
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    join(import.meta.dir, 'fixtures', 'stream-http.ps1'), '-Path', source], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanups.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    child.kill();
    await closed;
  });
  const port = await new Promise<string>((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error('Streaming fixture did not start')), 30_000);
    const finish = (error?: Error) => { clearTimeout(timer); error ? reject(error) : resolve(text.trim()); };
    child.once('error', finish);
    child.once('exit', code => finish(new Error(`Streaming fixture exited (${code})`)));
    child.stdout!.on('data', (bytes: Buffer) => {
      text += bytes.toString('utf8');
      if (text.includes('\n')) finish();
    });
  });
  if (!/^\d+$/.test(port)) throw new Error('Invalid streaming fixture port');
  return `http://127.0.0.1:${port}`;
}

async function sparseFile(source: string, size: number) {
  const file = await open(source, 'w');
  try {
    if (process.platform === 'win32') {
      const result = spawnSync('fsutil.exe', ['sparse', 'setflag', source], { windowsHide: true });
      if (result.status !== 0) throw new Error('Cannot create sparse archive test fixture');
    }
    await file.truncate(size);
  } finally { await file.close(); }
}

test('streams a download at the 15 GiB boundary with bounded memory', async () => {
  const root = await temporary(), destination = join(root, 'package.zip'), source = join(root, 'source.zip');
  await sparseFile(source, MAX_DOWNLOAD);
  const chunk = new Uint8Array(1024 * 1024);
  const hash = new Bun.CryptoHasher('sha256');
  for (let size = 0; size < MAX_DOWNLOAD; size += chunk.length) hash.update(chunk);
  const checksum = hash.digest('hex');
  let peak = 0;
  Bun.gc(true);
  const baseline = process.memoryUsage().rss;
  const server = await fileController(source);
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 10);
  try { await downloadUpload(server, '/uploads/servers/archives/package.zip', destination, checksum); }
  finally { clearInterval(timer); }
  expect(Bun.file(destination).size).toBe(MAX_DOWNLOAD);
  const downloaded = new Bun.CryptoHasher('sha256');
  let read = 0;
  for await (const bytes of Bun.file(destination).stream()) {
    downloaded.update(bytes);
    read += bytes.length;
    if (read >= 8 * 1024 * 1024) { Bun.gc(true); read = 0; }
  }
  expect(downloaded.digest('hex')).toBe(checksum);
  console.log(`15 GiB download RSS growth: ${Math.ceil((peak - baseline) / 1024 / 1024)} MiB`);
  expect(peak - baseline).toBeLessThan(192 * 1024 * 1024);
  expect((await readdir(root)).sort()).toEqual(['package.zip', 'source.zip']);
}, 600_000);

test('rejects oversized downloads and checksum failures without changing an existing file', async () => {
  const root = await temporary(), destination = join(root, 'package.zip'), oversized = join(root, 'oversized.zip');
  await sparseFile(oversized, MAX_DOWNLOAD + 1);
  await Bun.write(destination, 'previous package');
  const server = await fileController(oversized);
  await expect(downloadUpload(server, '/uploads/servers/oversized.zip', destination)).rejects.toThrow('15 GiB limit');
  await expect(downloadUpload(server, '/uploads/servers/checksum.zip', destination, '0'.repeat(64))).rejects.toThrow('Archive checksum mismatch');
  expect(await Bun.file(destination).text()).toBe('previous package');
  expect((await readdir(root)).sort()).toEqual(['oversized.zip', 'package.zip']);
});

test('downloads validated consecutive ranges without credentials and verifies the complete checksum', async () => {
  const root = await temporary(), destination = join(root, 'package.zip');
  const requests: Array<{ range: string | null; ifRange: string | null; authorization: string | null }> = [];
  const server = controller(request => {
    requests.push({ range: request.headers.get('range'), ifRange: request.headers.get('if-range'),
      authorization: request.headers.get('authorization') });
    const start = requests.length === 1 ? 0 : 4;
    return new Response(start === 0 ? 'AAAA' : 'BBBB', { status: 206,
      headers: { 'content-range': `bytes ${start}-${start + 3}/8`, etag: '"unchanged"' } });
  });
  await downloadUpload(server, '/uploads/servers/archive.zip', destination,
    new Bun.CryptoHasher('sha256').update('AAAABBBB').digest('hex'));
  expect(await Bun.file(destination).text()).toBe('AAAABBBB');
  expect(requests).toHaveLength(2);
  expect(requests[0]?.range).toBe('bytes=0-16777215');
  expect(requests[1]?.range).toBe('bytes=4-16777219');
  expect(requests[1]?.ifRange).toBe('"unchanged"');
  expect(requests.every(request => request.authorization === null)).toBe(true);
});

test('rejects changed ranges and oversized streamed range bodies while preserving the package', async () => {
  const root = await temporary(), destination = join(root, 'package.zip');
  await Bun.write(destination, 'previous package');
  let requests = 0;
  const changed = controller(() => {
    requests++;
    return new Response('AAAA', { status: 206,
      headers: { 'content-range': requests === 1 ? 'bytes 0-3/8' : 'bytes 4-7/9' } });
  });
  await expect(downloadUpload(changed, '/uploads/servers/archive.zip', destination)).rejects.toThrow('size changed');
  const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response('1234', { status: 206, headers: { 'content-range': 'bytes 0-1/2' } }),
  );
  try {
    await expect(downloadUpload('http://controller.invalid', '/uploads/servers/archive.zip', destination)).rejects.toThrow('advertised size or HTTP Range budget');
  } finally { fetch.mockRestore(); }
  expect(await Bun.file(destination).text()).toBe('previous package');
  expect(await readdir(root)).toEqual(['package.zip']);
});

async function sparseZip64(source: string, size: number, expanded = 0) {
  await sparseFile(source, size);
  const file = await open(source, 'r+');
  try {
    const name = Buffer.from('empty');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(name.length, 26);
    const extra = Buffer.alloc(expanded ? 20 : 12);
    extra.writeUInt16LE(1); extra.writeUInt16LE(extra.length - 4, 2);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(0xffffffff, 42);
    if (expanded) {
      central.writeUInt32LE(0xffffffff, 24);
      extra.writeBigUInt64LE(BigInt(expanded), 4);
    }
    const directorySize = central.length + name.length + extra.length;
    const directoryStart = size - 98 - directorySize;
    const localOffset = directoryStart - local.length - name.length;
    extra.writeBigUInt64LE(BigInt(localOffset), expanded ? 12 : 4);
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50);
    record.writeBigUInt64LE(44n, 4);
    record.writeBigUInt64LE(1n, 24); record.writeBigUInt64LE(1n, 32);
    record.writeBigUInt64LE(BigInt(directorySize), 40);
    record.writeBigUInt64LE(BigInt(directoryStart), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50);
    locator.writeBigUInt64LE(BigInt(directoryStart + directorySize), 8);
    locator.writeUInt32LE(1, 16);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(0xffff, 8); end.writeUInt16LE(0xffff, 10);
    end.writeUInt32LE(0xffffffff, 12); end.writeUInt32LE(0xffffffff, 16);
    const tail = Buffer.concat([local, name, central, name, extra, record, locator, end]);
    await file.write(tail, 0, tail.length, localOffset);
  } finally { await file.close(); }
}

test('extracts ZIP64 at exactly 15 GiB without buffering the archive and rejects one byte more', async () => {
  const root = await temporary(), source = join(root, 'archive.zip'), destination = join(root, 'install');
  await sparseZip64(source, MAX_DOWNLOAD);
  Bun.gc(true);
  const baseline = process.memoryUsage().rss;
  await extractZip(root, source, destination);
  expect(await Bun.file(join(destination, 'empty')).text()).toBe('');
  expect(process.memoryUsage().rss - baseline).toBeLessThan(64 * 1024 * 1024);
  const file = await open(source, 'r+');
  try { await file.truncate(MAX_DOWNLOAD + 1); } finally { await file.close(); }
  await expect(extractZip(root, source, destination)).rejects.toThrow('15 GiB limit');
}, 30_000);

test('ZIP64 rejects excessive entry sizes and unsafe numeric fields before output writes', async () => {
  const root = await temporary(), source = join(root, 'archive.zip'), destination = join(root, 'install');
  await sparseZip64(source, 1024, MAX_DOWNLOAD + 1);
  await expect(extractZip(root, source, destination)).rejects.toThrow('ZIP expanded size limit');
  expect(await Bun.file(join(destination, 'empty')).exists()).toBe(false);
  const file = await open(source, 'r+');
  try {
    const value = Buffer.alloc(8); value.writeBigUInt64LE(2n ** 63n);
    await file.write(value, 0, value.length, 1024 - 42 + 8);
  } finally { await file.close(); }
  await expect(extractZip(root, source, destination)).rejects.toThrow('safe integer range');
});

test('streams a 300 MiB deflated entry through preflight and extraction with bounded memory', async () => {
  const root = await temporary(), source = join(root, 'archive.zip'), destination = join(root, 'install');
  const chunk = Buffer.alloc(1024 * 1024), compressed: Buffer[] = [];
  const hash = new Bun.CryptoHasher('sha256');
  const data = Readable.from((function* () {
    for (let i = 0; i < 300; i++) { hash.update(chunk); yield chunk; }
  })(), { objectMode: false });
  await pipeline(data, createDeflateRaw(), new Writable({
    write(bytes: Buffer, _encoding, callback) { compressed.push(bytes); callback(); },
  }));
  const payload = Buffer.concat(compressed), name = Buffer.from('large.bin');
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(payload.length, 18); local.writeUInt32LE(300 * chunk.length, 22); local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(payload.length, 20); central.writeUInt32LE(300 * chunk.length, 24); central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(local.length + name.length + payload.length, 16);
  await Bun.write(source, Buffer.concat([local, name, payload, central, name, end]));
  Bun.gc(true);
  const baseline = process.memoryUsage().rss;
  let peak = baseline;
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 10);
  try { await extractZip(root, source, destination); } finally { clearInterval(timer); }
  const output = Bun.file(join(destination, 'large.bin'));
  expect(output.size).toBe(300 * chunk.length);
  const actual = new Bun.CryptoHasher('sha256');
  let read = 0;
  for await (const bytes of output.stream()) {
    actual.update(bytes);
    read += bytes.length;
    if (read >= 8 * 1024 * 1024) { Bun.gc(true); read = 0; }
  }
  expect(actual.digest('hex')).toBe(hash.digest('hex'));
  expect(peak - baseline).toBeLessThan(192 * 1024 * 1024);
}, 120_000);

test('ZIP metadata remains bounded without a fixed entry-count limit', async () => {
  const root = await temporary(), source = join(root, 'archive.zip');
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (let i = 0; i < 1001; i++) {
    const name = Buffer.from(`entry-${i}/`), local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name); centrals.push(central, name);
    offset += local.length + name.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1001, 8); end.writeUInt16LE(1001, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  await Bun.write(source, Buffer.concat([...locals, directory, end]));
  const destination = join(root, 'install');
  await extractZip(root, source, destination);
  expect(await readdir(destination)).toHaveLength(1001);
  const file = await open(source, 'w');
  try {
    const size = MAX_ZIP_METADATA + 1;
    await file.truncate(size + 22);
    end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
    end.writeUInt32LE(size, 12); end.writeUInt32LE(0, 16);
    await file.write(end, 0, end.length, size);
  } finally { await file.close(); }
  await expect(extractZip(root, source, destination)).rejects.toThrow('metadata exceeds 16 MiB limit');
}, 120_000);

