import { describe, expect, it } from 'bun:test';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { DNS_CLASS_IN, DNS_TYPES } from './constants';
import { decodeMessage, encodeName, type DnsMessage } from './dns-codec';
import type { MdnsInterface } from './interface';
import {
  buildIdentity,
  buildReply,
  detectConflict,
  startMdnsResponder,
  type MdnsResponderConfig,
} from './responder';

const loopback: MdnsInterface = {
  name: 'lo',
  address: '127.0.0.1',
  netmask: '255.0.0.0',
  mac: '',
  virtual: false,
};

const config: MdnsResponderConfig = {
  hostname: 'lannexus',
  domain: 'local',
  serviceName: 'lanNexus2',
  servicePort: 5173,
};

function buildQuery(name: string, type: number, cls = DNS_CLASS_IN, id = 0x1234): Buffer {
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

function decodeQuery(name: string, type: number): DnsMessage {
  const decoded = decodeMessage(buildQuery(name, type));
  if (!decoded) throw new Error('test query failed to decode');
  return decoded;
}

describe('mDNS responder', () => {
  it('builds the advertised identity', () => {
    const identity = buildIdentity(config, loopback);
    expect(identity.hostFqdn).toBe('lannexus.local');
    expect(identity.serviceFqdn).toBe('lanNexus2._http._tcp.local');
    expect(identity.serviceTypeFqdn).toBe('_http._tcp.local');
    expect(identity.serviceEnumerationFqdn).toBe('_services._dns-sd._udp.local');
    expect(identity.servicePort).toBe(5173);
    expect(identity.address).toBe('127.0.0.1');
    expect(identity.ttlSeconds).toBe(120);
  });

  it('answers an A query for the advertised host', () => {
    const identity = buildIdentity(config, loopback);
    const reply = buildReply(decodeQuery('lannexus.local', DNS_TYPES.A), identity, { unicast: true });
    expect(reply).not.toBeNull();

    const response = decodeMessage(reply!);
    expect(response).not.toBeNull();
    expect(response!.answers).toHaveLength(1);
    expect(response!.answers[0]!.type).toBe(DNS_TYPES.A);
    expect(response!.answers[0]!.data).toEqual(Buffer.from([127, 0, 0, 1]));
  });

  it('answers SRV and TXT queries for the service instance', () => {
    const identity = buildIdentity(config, loopback);
    const srv = decodeMessage(buildReply(decodeQuery('lannexus2._http._tcp.local', DNS_TYPES.SRV), identity, { unicast: true })!);
    expect(srv!.answers[0]!.type).toBe(DNS_TYPES.SRV);
    expect(srv!.answers[0]!.data.readUInt16BE(4)).toBe(5173);

    const txt = decodeMessage(buildReply(decodeQuery('lannexus2._http._tcp.local', DNS_TYPES.TXT), identity, { unicast: true })!);
    expect(txt!.answers[0]!.type).toBe(DNS_TYPES.TXT);
  });

  it('answers a PTR query for the service type', () => {
    const identity = buildIdentity(config, loopback);
    const ptr = decodeMessage(buildReply(decodeQuery('_http._tcp.local', DNS_TYPES.PTR), identity, { unicast: true })!);
    expect(ptr!.answers[0]!.type).toBe(DNS_TYPES.PTR);
  });

  it('ignores queries for names it does not own', () => {
    const identity = buildIdentity(config, loopback);
    expect(buildReply(decodeQuery('other.local', DNS_TYPES.A), identity, { unicast: true })).toBeNull();
    expect(buildReply(decodeQuery('google.com', DNS_TYPES.A), identity, { unicast: true })).toBeNull();
  });

  it('echoes the question and id for unicast replies only', () => {
    const identity = buildIdentity(config, loopback);
    const unicast = decodeMessage(
      buildReply(decodeQuery('lannexus.local', DNS_TYPES.A), identity, { unicast: true })!,
    )!;
    expect(unicast.id).toBe(0x1234);
    expect(unicast.questions).toHaveLength(1);

    const multicast = decodeMessage(
      buildReply(decodeQuery('lannexus.local', DNS_TYPES.A), identity, { unicast: false })!,
    )!;
    expect(multicast.id).toBe(0);
    expect(multicast.questions).toHaveLength(0);
  });

  it('detects a conflicting A record but ignores its own address', () => {
    const identity = buildIdentity(config, loopback);
    const own = buildQuery('lannexus.local', DNS_TYPES.A);
    // Turn the query into a response carrying our own address.
    own.writeUInt16BE(0x8400, 2);
    expect(detectConflict(decodeMessage(own)!, identity)).toBe(false);

    const conflict = decodeMessage(buildQuery('lannexus.local', DNS_TYPES.A))!;
    conflict.flags = 0x8400;
    conflict.answers = [
      {
        name: 'lannexus.local',
        type: DNS_TYPES.A,
        class: DNS_CLASS_IN,
        ttl: 120,
        data: Buffer.from([192, 168, 1, 99]),
      },
    ];
    expect(detectConflict(conflict, identity)).toBe(true);
  });

  it('replies to a unicast query over a real socket', async () => {
    const responder = await startMdnsResponder(config, {
      port: 0,
      iface: loopback,
      multicast: false,
    });
    const client = createSocket('udp4');
    const listening = once(client, 'listening');
    client.bind(0, '127.0.0.1');
    await listening;

    try {
      const replyPromise = once(client, 'message', { signal: AbortSignal.timeout(2000) });
      client.send(buildQuery('lannexus.local', DNS_TYPES.A), responder.port, '127.0.0.1');
      const [message] = await replyPromise;
      const decoded = decodeMessage(message as Buffer);
      expect(decoded).not.toBeNull();
      expect(decoded!.answers[0]!.type).toBe(DNS_TYPES.A);
    } finally {
      client.close();
      await responder.close();
    }
  });

  it('rejects startup when no interface is available', async () => {
    await expect(
      startMdnsResponder(config, { port: 0, iface: null, multicast: false }),
    ).rejects.toThrow();
  });
});
