import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { assertZipFile, extractImages, readJsonEntry, readManifest } from '../src/ingest/zip';
import { createTestContext, uploadForm } from './helpers/app';

interface Entry {
  name: string;
  data: Buffer;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Independent stored ZIP64 fixture: all sizes and offsets use ZIP64 extras,
 * including for tiny files. A gap before entry 2 is a sparse hole, NOT payload.
 * This exercises >4 GiB addressing without reading/writing 4 GiB in normal CI.
 */
async function writeZip64(filePath: string, entries: Entry[], secondOffset?: number) {
  const file = await open(filePath, 'w');
  let offset = 0;
  const central: Buffer[] = [];
  try {
    for (const [index, entry] of entries.entries()) {
      if (index === 1 && secondOffset !== undefined) offset = secondOffset;
      const name = Buffer.from(entry.name);
      const extra = Buffer.alloc(20);
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(16, 2);
      extra.writeBigUInt64LE(BigInt(entry.data.length), 4);
      extra.writeBigUInt64LE(BigInt(entry.data.length), 12);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(45, 4);
      local.writeUInt32LE(crc32(entry.data), 14);
      local.writeUInt32LE(0xffffffff, 18);
      local.writeUInt32LE(0xffffffff, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(extra.length, 28);
      const record = Buffer.concat([local, name, extra, entry.data]);
      await file.write(record, 0, record.length, offset);

      const centralExtra = Buffer.alloc(28);
      extra.copy(centralExtra);
      centralExtra.writeUInt16LE(24, 2);
      centralExtra.writeBigUInt64LE(BigInt(offset), 20);
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(45, 4);
      header.writeUInt16LE(45, 6);
      header.writeUInt32LE(crc32(entry.data), 16);
      header.writeUInt32LE(0xffffffff, 20);
      header.writeUInt32LE(0xffffffff, 24);
      header.writeUInt16LE(name.length, 28);
      header.writeUInt16LE(centralExtra.length, 30);
      header.writeUInt32LE(0xffffffff, 42);
      central.push(Buffer.concat([header, name, centralExtra]));
      offset += record.length;
    }
    const directory = Buffer.concat(central);
    await file.write(directory, 0, directory.length, offset);
    const endOffset = offset + directory.length;
    const end = Buffer.alloc(56 + 20 + 22);
    end.writeUInt32LE(0x06064b50, 0);
    end.writeBigUInt64LE(44n, 4);
    end.writeUInt16LE(45, 12);
    end.writeUInt16LE(45, 14);
    end.writeBigUInt64LE(BigInt(entries.length), 24);
    end.writeBigUInt64LE(BigInt(entries.length), 32);
    end.writeBigUInt64LE(BigInt(directory.length), 40);
    end.writeBigUInt64LE(BigInt(offset), 48);
    end.writeUInt32LE(0x07064b50, 56);
    end.writeBigUInt64LE(BigInt(endOffset), 64);
    end.writeUInt32LE(1, 72);
    end.writeUInt32LE(0x06054b50, 76);
    end.writeUInt16LE(0xffff, 84);
    end.writeUInt16LE(0xffff, 86);
    end.writeUInt32LE(0xffffffff, 88);
    end.writeUInt32LE(0xffffffff, 92);
    await file.write(end, 0, end.length, endOffset);
  } finally {
    await file.close();
  }
}

describe('ZIP64 transfer regressions', () => {
  const temporary: string[] = [];
  function temporaryZip() {
    const dir = mkdtempSync('/tmp/opencode/repo-zip64-');
    temporary.push(dir);
    return path.join(dir, 'export.zip');
  }
  afterEach(() => {
    for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('reads forced ZIP64 metadata and extracts image bytes without altering them', async () => {
    const zip = temporaryZip();
    const manifest = Buffer.from('{"id":"zip64-game","name":"ZIP64 Game"}');
    const image = Buffer.from([0, 255, 128, 13, 10]);
    await writeZip64(zip, [
      { name: 'manifest.json', data: manifest },
      { name: 'images/icon.png', data: image },
      { name: 'archive/ignored.zip', data: Buffer.alloc(8192) },
    ]);
    await assertZipFile(zip);
    expect(await readManifest(zip)).toEqual(manifest);
    expect(await readJsonEntry(zip, 'absent.json')).toBeNull();
    const output = path.join(path.dirname(zip), 'images');
    expect(await extractImages(zip, output)).toEqual(['icon.png']);
    expect(Buffer.from(await Bun.file(path.join(output, 'icon.png')).arrayBuffer())).toEqual(image);
  });

  it('reads metadata and images whose ZIP64 local and central offsets exceed 4 GiB (sparse, not a full transfer)', async () => {
    const zip = temporaryZip();
    const metadata = Buffer.from('{"id":7,"name":"Large-offset server"}');
    const image = Buffer.from('image beyond the 32-bit boundary');
    await writeZip64(zip, [
      { name: 'manifest.json', data: Buffer.from('{}') },
      { name: 'game-server.json', data: metadata },
      { name: 'images/icon.png', data: image },
    ], 2 ** 32 + 4096);
    const info = await stat(zip);
    expect(info.size).toBeGreaterThan(2 ** 32);
    // Verify this test did not accidentally allocate a multi-gigabyte fixture.
    expect(info.blocks * 512).toBeLessThan(1024 * 1024);
    expect(await readJsonEntry(zip, 'game-server.json')).toEqual(metadata);
    expect(await readManifest(zip)).toEqual(Buffer.from('{}'));
    const output = path.join(path.dirname(zip), 'images');
    expect(await extractImages(zip, output)).toEqual(['icon.png']);
    expect(await Bun.file(path.join(output, 'icon.png')).text()).toBe(image.toString());
  }, 10_000);

  it('enforces exact metadata size boundaries on forced ZIP64 entries', async () => {
    const zip = temporaryZip();
    const data = Buffer.from('12345678');
    await writeZip64(zip, [{ name: 'game-server.json', data }]);
    expect(await readJsonEntry(zip, 'game-server.json', {
      maxEntryBytes: 8, maxTotalBytes: 8, maxEntries: 1,
    })).toEqual(data);
    await expect(readJsonEntry(zip, 'game-server.json', {
      maxEntryBytes: 7, maxTotalBytes: 8, maxEntries: 1,
    })).rejects.toThrow();
    await expect(readJsonEntry(zip, 'game-server.json', {
      maxEntryBytes: 8, maxTotalBytes: 7, maxEntries: 1,
    })).rejects.toThrow();
  });

  it('rejects duplicate forced ZIP64 manifests instead of selecting one', async () => {
    const zip = temporaryZip();
    await writeZip64(zip, [
      { name: 'game-server.json', data: Buffer.from('{"id":1}') },
      { name: 'game-server.json', data: Buffer.from('{"id":2}') },
    ]);
    await expect(readJsonEntry(zip, 'game-server.json')).rejects.toThrow();
  });

  it('counts skipped ZIP64 records toward the central-directory entry limit', async () => {
    const zip = temporaryZip();
    await writeZip64(zip, [
      { name: 'archive/ignored.zip', data: Buffer.alloc(16) },
      { name: 'manifest.json', data: Buffer.from('{}') },
    ]);
    expect(await readManifest(zip, {
      maxEntryBytes: 2, maxTotalBytes: 2, maxEntries: 2,
    })).toEqual(Buffer.from('{}'));
    await expect(readManifest(zip, {
      maxEntryBytes: 2, maxTotalBytes: 2, maxEntries: 1,
    })).rejects.toThrow();
  });

  it('keeps the 1 MB metadata cap even when the ZIP64 archive budget is larger', async () => {
    const ctx = createTestContext({ REPO_ZIP_MAX_ENTRY_BYTES: 2_000_000 });
    try {
      const zip = temporaryZip();
      const oversized = Buffer.from(JSON.stringify({ id: 8, name: 'Metadata bomb', padding: 'x'.repeat(1_000_000) }));
      await writeZip64(zip, [{ name: 'game-server.json', data: oversized }]);
      const response = await ctx.app.request('/servers', {
        method: 'POST', body: uploadForm(new Uint8Array(await Bun.file(zip).arrayBuffer())),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect((await ctx.app.request('/servers/8')).status).toBe(404);
    } finally {
      ctx.cleanup();
    }
  });

  it('ingests and downloads a forced ZIP64 server export byte-for-byte', async () => {
    const ctx = createTestContext();
    try {
      const zip = temporaryZip();
      await writeZip64(zip, [
        { name: 'game-server.json', data: Buffer.from('{"id":7,"name":"ZIP64 Server"}') },
        { name: 'archive/server-archive.zip', data: Buffer.from('nested archive payload') },
        { name: 'configs/server.cfg', data: Buffer.from('port=1234\r\n') },
      ]);
      const bytes = new Uint8Array(await Bun.file(zip).arrayBuffer());
      const uploaded = await ctx.app.request('/servers', { method: 'POST', body: uploadForm(bytes) });
      expect(uploaded.status).toBe(201);
      expect(await uploaded.json()).toMatchObject({ id: '7', name: 'ZIP64 Server', size: bytes.length });
      const downloaded = await ctx.app.request('/servers/7/download');
      expect(downloaded.status).toBe(200);
      expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(bytes);
    } finally {
      ctx.cleanup();
    }
  });
});
