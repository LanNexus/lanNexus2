import { DNS_CACHE_FLUSH, DNS_CLASS_IN, DNS_TYPES } from './constants';

export interface DnsQuestion {
  name: string;
  type: number;
  class: number;
}

export interface DnsRecord {
  name: string;
  type: number;
  class: number;
  ttl: number;
  data: Buffer;
}

export interface DnsMessage {
  id: number;
  flags: number;
  questions: DnsQuestion[];
  /** Answer Section only, used for known-answer suppression. */
  answerSection: DnsRecord[];
  /** Answer + authority + additional records, used for conflict detection. */
  answers: DnsRecord[];
}

/** Lowercase a DNS name and strip any trailing root dot. */
export function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\.+$/, '');
}

export function isNameEqual(a: string, b: string): boolean {
  return normalizeName(a) === normalizeName(b);
}

/** Encode a dotted name as uncompressed DNS labels. */
export function encodeName(name: string): Buffer {
  const normalized = normalizeName(name);
  const labels = normalized === '' ? [] : normalized.split('.');
  const parts: Buffer[] = [];

  for (const label of labels) {
    if (label.length === 0 || label.length > 63) {
      throw new Error(`invalid DNS label: ${label}`);
    }
    const buf = Buffer.allocUnsafe(1 + label.length);
    buf[0] = label.length;
    buf.write(label, 1, 'ascii');
    parts.push(buf);
  }

  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

/**
 * Decode a DNS name starting at `start`. Handles RFC 1035 compression
 * pointers and rejects loops and truncated input. Returns the offset just
 * after the name in the original message (pointers count as two bytes).
 */
export function decodeName(packet: Buffer, start: number): { name: string; offset: number } {
  const labels: string[] = [];
  const visited = new Set<number>();
  let offset = start;
  let nextOffset = -1;
  let jumped = false;

  for (;;) {
    if (offset >= packet.length) throw new Error('truncated DNS name');
    if (visited.has(offset)) throw new Error('DNS name pointer loop');
    visited.add(offset);

    const length = packet[offset]!;
    if (length === 0) {
      offset += 1;
      if (!jumped) nextOffset = offset;
      break;
    }

    if ((length & 0xc0) === 0xc0) {
      if (offset + 1 >= packet.length) throw new Error('truncated DNS pointer');
      const pointer = ((length & 0x3f) << 8) | packet[offset + 1]!;
      if (!jumped) nextOffset = offset + 2;
      jumped = true;
      offset = pointer;
      continue;
    }

    if (length > 63) throw new Error('invalid DNS label length');
    if (offset + 1 + length > packet.length) throw new Error('truncated DNS label');
    labels.push(packet.subarray(offset + 1, offset + 1 + length).toString('ascii'));
    offset += 1 + length;
  }

  if (nextOffset < 0) nextOffset = offset;
  return { name: normalizeName(labels.join('.')), offset: nextOffset };
}

/**
 * Parse a DNS message. Returns null for anything malformed instead of throwing
 * so the socket handler can silently drop bad packets.
 */
export function decodeMessage(packet: Buffer): DnsMessage | null {
  if (packet.length < 12) return null;

  const id = packet.readUInt16BE(0);
  const flags = packet.readUInt16BE(2);
  const questionCount = packet.readUInt16BE(4);
  const answerCount = packet.readUInt16BE(6);
  const authorityCount = packet.readUInt16BE(8);
  const additionalCount = packet.readUInt16BE(10);

  try {
    let offset = 12;
    const questions: DnsQuestion[] = [];

    for (let i = 0; i < questionCount; i++) {
      const decoded = decodeName(packet, offset);
      offset = decoded.offset;
      if (offset + 4 > packet.length) return null;
      const type = packet.readUInt16BE(offset);
      const cls = packet.readUInt16BE(offset + 2);
      offset += 4;
      questions.push({ name: decoded.name, type, class: cls });
    }

    const answers: DnsRecord[] = [];
    const answerSection: DnsRecord[] = [];
    const recordCount = answerCount + authorityCount + additionalCount;
    for (let i = 0; i < recordCount; i++) {
      const decoded = decodeName(packet, offset);
      offset = decoded.offset;
      if (offset + 10 > packet.length) return null;
      const type = packet.readUInt16BE(offset);
      const cls = packet.readUInt16BE(offset + 2);
      const ttl = packet.readUInt32BE(offset + 4);
      const dataLength = packet.readUInt16BE(offset + 8);
      offset += 10;
      if (offset + dataLength > packet.length) return null;
      const data = packet.subarray(offset, offset + dataLength);
      offset += dataLength;
      const record: DnsRecord = { name: decoded.name, type, class: cls, ttl, data };
      answers.push(record);
      if (i < answerCount) answerSection.push(record);
    }

    return { id, flags, questions, answerSection, answers };
  } catch {
    return null;
  }
}

/** Encode a response with QR=1 and AA=1. Names are emitted uncompressed. */
export function encodeResponse(options: {
  id: number;
  questions: DnsQuestion[];
  answers: DnsRecord[];
}): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(options.id & 0xffff, 0);
  header.writeUInt16BE(0x8400, 2); // QR=1, AA=1
  header.writeUInt16BE(options.questions.length, 4);
  header.writeUInt16BE(options.answers.length, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);

  const parts: Buffer[] = [header];

  for (const question of options.questions) {
    parts.push(encodeName(question.name));
    const tail = Buffer.alloc(4);
    tail.writeUInt16BE(question.type, 0);
    tail.writeUInt16BE(question.class, 2);
    parts.push(tail);
  }

  for (const answer of options.answers) {
    parts.push(encodeName(answer.name));
    const fixed = Buffer.alloc(10);
    fixed.writeUInt16BE(answer.type, 0);
    fixed.writeUInt16BE(answer.class, 2);
    fixed.writeUInt32BE(answer.ttl, 4);
    fixed.writeUInt16BE(answer.data.length, 8);
    parts.push(fixed, answer.data);
  }

  return Buffer.concat(parts);
}

function ipv4ToBuffer(address: string): Buffer {
  const parts = address.split('.');
  if (parts.length !== 4) throw new Error(`invalid IPv4 address: ${address}`);

  const buf = Buffer.alloc(4);
  for (let i = 0; i < 4; i++) {
    const value = Number(parts[i]);
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new Error(`invalid IPv4 address: ${address}`);
    }
    buf[i] = value;
  }
  return buf;
}

/** A unique-record A record (cache-flush set). */
export function aRecord(name: string, address: string, ttl: number): DnsRecord {
  return {
    name: normalizeName(name),
    type: DNS_TYPES.A,
    class: DNS_CLASS_IN | DNS_CACHE_FLUSH,
    ttl,
    data: ipv4ToBuffer(address),
  };
}

/** A shared PTR record (cache-flush clear). */
export function ptrRecord(name: string, target: string, ttl: number): DnsRecord {
  return {
    name: normalizeName(name),
    type: DNS_TYPES.PTR,
    class: DNS_CLASS_IN,
    ttl,
    data: encodeName(target),
  };
}

/** An SRV record pointing at `target` on `port` (cache-flush set). */
export function srvRecord(name: string, target: string, port: number, ttl: number): DnsRecord {
  const targetName = encodeName(target);
  const data = Buffer.alloc(6 + targetName.length);
  data.writeUInt16BE(0, 0); // priority
  data.writeUInt16BE(0, 2); // weight
  data.writeUInt16BE(port, 4);
  targetName.copy(data, 6);

  return {
    name: normalizeName(name),
    type: DNS_TYPES.SRV,
    class: DNS_CLASS_IN | DNS_CACHE_FLUSH,
    ttl,
    data,
  };
}

/** A TXT record (cache-flush set). Each string is length-prefixed. */
export function txtRecord(name: string, texts: string[], ttl: number): DnsRecord {
  const parts: Buffer[] = [];

  if (texts.length === 0) {
    parts.push(Buffer.from([0]));
  } else {
    for (const text of texts) {
      const bytes = Buffer.from(text, 'utf8');
      if (bytes.length > 255) throw new Error('DNS TXT string exceeds 255 bytes');
      parts.push(Buffer.from([bytes.length]), bytes);
    }
  }

  return {
    name: normalizeName(name),
    type: DNS_TYPES.TXT,
    class: DNS_CLASS_IN | DNS_CACHE_FLUSH,
    ttl,
    data: Buffer.concat(parts),
  };
}
