import { describe, expect, it } from 'bun:test';
import { DNS_CLASS_IN, DNS_TYPES } from './constants';
import {
  aRecord,
  decodeMessage,
  decodeName,
  encodeName,
  encodeResponse,
  isNameEqual,
  normalizeName,
  ptrRecord,
  srvRecord,
  txtRecord,
} from './dns-codec';

function buildQuery(
  name: string,
  type: number,
  cls: number = DNS_CLASS_IN,
  id = 0x1234,
): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(0, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(type, 0);
  tail.writeUInt16BE(cls, 2);
  return Buffer.concat([header, encodeName(name), tail]);
}

describe('dns-codec', () => {
  it('normalizes and compares names case-insensitively', () => {
    expect(normalizeName('Lannexus.Local.')).toBe('lannexus.local');
    expect(normalizeName('')).toBe('');
    expect(isNameEqual('Lannexus.Local', 'lannexus.local.')).toBe(true);
    expect(isNameEqual('lannexus.local', 'other.local')).toBe(false);
  });

  it('round-trips a dotted name through the wire format', () => {
    const encoded = encodeName('lannexus.local');
    expect(encoded).toEqual(Buffer.from([8, ...Buffer.from('lannexus'), 5, ...Buffer.from('local'), 0]));

    const decoded = decodeName(encoded, 0);
    expect(decoded.name).toBe('lannexus.local');
    expect(decoded.offset).toBe(encoded.length);
  });

  it('rejects labels longer than 63 bytes', () => {
    expect(() => encodeName(`${'a'.repeat(64)}.local`)).toThrow();
  });

  it('decodes compression pointers and reports the original offset', () => {
    const body = Buffer.concat([
      Buffer.from([7]),
      Buffer.from('example'),
      Buffer.from([3]),
      Buffer.from('com'),
      Buffer.from([0]),
    ]);
    const pointer = Buffer.from([0xc0, 0x00]);
    const packet = Buffer.concat([body, pointer]);
    const decoded = decodeName(packet, body.length);
    expect(decoded.name).toBe('example.com');
    expect(decoded.offset).toBe(body.length + 2);
  });

  it('rejects pointer loops', () => {
    const pointer = Buffer.from([0xc0, 0x00]);
    expect(() => decodeName(pointer, 0)).toThrow();
  });

  it('decodes a query message', () => {
    const message = decodeMessage(buildQuery('lannexus.local', DNS_TYPES.A));
    expect(message).not.toBeNull();
    expect(message!.id).toBe(0x1234);
    expect(message!.questions).toEqual([
      { name: 'lannexus.local', type: DNS_TYPES.A, class: DNS_CLASS_IN },
    ]);
    expect(message!.answerSection).toEqual([]);
    expect(message!.answers).toEqual([]);
  });

  it('drops malformed packets instead of throwing', () => {
    expect(decodeMessage(Buffer.alloc(4))).toBeNull();
    expect(decodeMessage(Buffer.alloc(12))).not.toBeNull(); // header only, no questions
    expect(decodeMessage(Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 99]))).toBeNull();
  });

  it('encodes a response with QR and AA set', () => {
    const response = encodeResponse({
      id: 0,
      questions: [],
      answers: [aRecord('lannexus.local', '192.168.1.20', 120)],
    });
    expect(response.readUInt16BE(2)).toBe(0x8400);
    expect(response.readUInt16BE(6)).toBe(1);

    const decoded = decodeMessage(response);
    expect(decoded).not.toBeNull();
    expect(decoded!.answers).toHaveLength(1);
    expect(decoded!.answerSection).toHaveLength(1);
    expect(decoded!.answers[0]!.type).toBe(DNS_TYPES.A);
    expect(decoded!.answers[0]!.data).toEqual(Buffer.from([192, 168, 1, 20]));
  });

  it('builds SRV, PTR and TXT records', () => {
    const srv = srvRecord('lanNexus2._http._tcp.local', 'lannexus.local', 5173, 120);
    expect(srv.type).toBe(DNS_TYPES.SRV);
    expect(srv.data.readUInt16BE(4)).toBe(5173);
    expect(decodeName(srv.data, 6).name).toBe('lannexus.local');

    const ptr = ptrRecord('_http._tcp.local', 'lanNexus2._http._tcp.local', 120);
    expect(ptr.type).toBe(DNS_TYPES.PTR);
    expect(decodeName(ptr.data, 0).name).toBe('lannexus2._http._tcp.local');

    const txt = txtRecord('lanNexus2._http._tcp.local', ['path=/', 'tls=false'], 120);
    expect(txt.type).toBe(DNS_TYPES.TXT);
    expect(txt.data[0]).toBe(6);
    expect(txt.data.subarray(1, 7).toString()).toBe('path=/');
  });

  it('rejects invalid IPv4 addresses', () => {
    expect(() => aRecord('lannexus.local', '999.1.1.1', 120)).toThrow();
    expect(() => aRecord('lannexus.local', '192.168.1', 120)).toThrow();
  });
});
