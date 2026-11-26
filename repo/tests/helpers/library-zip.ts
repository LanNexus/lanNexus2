import { deflateSync } from 'fflate';
import { makeZip } from './zip';

export const ATTACHMENT_PATH = 'library-files/12345678-1234-4234-8234-123456789abc.zip';
export const NESTED_ZIP = makeZip({ 'readme.txt': 'Optional tools: café\n' });

export function attachment(overrides: Record<string, unknown> = {}) {
  return {
    path: ATTACHMENT_PATH,
    name: '  Outils 日本語  ',
    description: '  Première ligne\n\t第二行  ',
    os: 'any',
    originalFilename: 'Outils 日本語.ZIP',
    size: NESTED_ZIP.length,
    ...overrides,
  };
}

export interface ZipRecord {
  name: string;
  data: Uint8Array;
  flags?: number;
  attributes?: number;
  declaredSize?: number;
  deflated?: boolean;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Stored records, independently constructed to allow duplicate names, hostile
 * headers and forced ZIP64 even for tiny fixtures. No production ZIP writer. */
export function recordZip(entries: ZipRecord[], zip64 = false): Uint8Array {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const size = entry.declaredSize ?? entry.data.length;
    const compressed = entry.deflated ? deflateSync(entry.data) : entry.data;
    const extra = Buffer.alloc(zip64 ? 20 : 0);
    if (zip64) {
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(16, 2);
      extra.writeBigUInt64LE(BigInt(size), 4);
      extra.writeBigUInt64LE(BigInt(compressed.length), 12);
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(zip64 ? 45 : 20, 4);
    local.writeUInt16LE(entry.flags ?? 0, 6);
    local.writeUInt16LE(entry.deflated ? 8 : 0, 8);
    local.writeUInt32LE(crc32(entry.data), 14);
    local.writeUInt32LE(zip64 ? 0xffffffff : compressed.length, 18);
    local.writeUInt32LE(zip64 ? 0xffffffff : size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const bytes = Buffer.concat([local, name, extra, compressed]);
    locals.push(bytes);
    const centralExtra = zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
    if (zip64) {
      extra.copy(centralExtra);
      centralExtra.writeUInt16LE(24, 2);
      centralExtra.writeBigUInt64LE(BigInt(offset), 20);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x032d, 4);
    central.writeUInt16LE(zip64 ? 45 : 20, 6);
    central.writeUInt16LE(entry.flags ?? 0, 8);
    central.writeUInt16LE(entry.deflated ? 8 : 0, 10);
    central.writeUInt32LE(crc32(entry.data), 16);
    central.writeUInt32LE(zip64 ? 0xffffffff : compressed.length, 20);
    central.writeUInt32LE(zip64 ? 0xffffffff : size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(centralExtra.length, 30);
    central.writeUInt32LE(entry.attributes ?? 0, 38);
    central.writeUInt32LE(zip64 ? 0xffffffff : offset, 42);
    directory.push(Buffer.concat([central, name, centralExtra]));
    offset += bytes.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(zip64 ? 98 : 22);
  const eocd = zip64 ? 76 : 0;
  if (zip64) {
    end.writeUInt32LE(0x06064b50, 0);
    end.writeBigUInt64LE(44n, 4);
    end.writeUInt16LE(45, 12);
    end.writeUInt16LE(45, 14);
    end.writeBigUInt64LE(BigInt(entries.length), 24);
    end.writeBigUInt64LE(BigInt(entries.length), 32);
    end.writeBigUInt64LE(BigInt(central.length), 40);
    end.writeBigUInt64LE(BigInt(offset), 48);
    end.writeUInt32LE(0x07064b50, 56);
    end.writeBigUInt64LE(BigInt(offset + central.length), 64);
    end.writeUInt32LE(1, 72);
  }
  end.writeUInt32LE(0x06054b50, eocd);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, eocd + 8);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, eocd + 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : central.length, eocd + 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : offset, eocd + 16);
  return new Uint8Array(Buffer.concat([...locals, central, end]));
}
