import { describe, expect, it, spyOn } from 'bun:test';
import { createSocket, type Socket } from 'node:dgram';
import { once } from 'node:events';
import {
  DNS_CACHE_FLUSH,
  DNS_CLASS_IN,
  DNS_TYPES,
  LEGACY_TTL_SECONDS,
  MAX_ANSWERS,
  MAX_ANSWERED_QUESTIONS,
  MAX_RESPONSE_BYTES,
  RATE_LIMIT_CAPACITY,
  RATE_LIMIT_GLOBAL_PER_SECOND,
} from './constants';
import { aRecord, decodeMessage, encodeName, type DnsMessage } from './dns-codec';
import type { MdnsInterface } from './interface';
import {
  buildIdentity,
  buildReply,
  detectConflict,
  startMdnsResponder,
  type MdnsResponder,
  type MdnsResponderConfig,
  type StartMdnsOptions,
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

function bindUdp(socket: Socket, port: number, address: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onListening = () => {
      socket.off('error', onError);
      resolve();
    };
    const onError = (error: Error) => {
      socket.off('listening', onListening);
      reject(error);
    };
    socket.once('listening', onListening);
    socket.once('error', onError);
    socket.bind(port, address);
  });
}

async function bindClient(address = '127.0.0.1'): Promise<Socket> {
  const socket = createSocket('udp4');
  await bindUdp(socket, 0, address);
  return socket;
}

function startResponder(options: Partial<StartMdnsOptions> = {}): Promise<MdnsResponder> {
  return startMdnsResponder(config, {
    port: 0,
    iface: loopback,
    multicast: false,
    ...options,
  });
}

function buildQuery(
  questions: Array<{ name: string; type: number; cls?: number }>,
  id = 0x1234,
): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(questions.length, 4);
  const parts: Buffer[] = [header];

  for (const question of questions) {
    parts.push(encodeName(question.name));
    const tail = Buffer.alloc(4);
    tail.writeUInt16BE(question.type, 0);
    tail.writeUInt16BE(question.cls ?? DNS_CLASS_IN, 2);
    parts.push(tail);
  }

  return Buffer.concat(parts);
}

function decodeQuery(name: string, type: number): DnsMessage {
  const decoded = decodeMessage(buildQuery([{ name, type }]));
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

  it('rejects names that exceed the DNS length limit', () => {
    expect(() =>
      buildIdentity({ ...config, hostname: 'a'.repeat(63), domain: `${'b'.repeat(250)}.local` }, loopback),
    ).toThrow();
  });

  it('answers an A query for the advertised host', () => {
    const identity = buildIdentity(config, loopback);
    const reply = buildReply(decodeQuery('lannexus.local', DNS_TYPES.A), identity, 'legacy');
    expect(reply).not.toBeNull();

    const response = decodeMessage(reply!);
    expect(response).not.toBeNull();
    expect(response!.answers).toHaveLength(1);
    expect(response!.answers[0]!.type).toBe(DNS_TYPES.A);
    expect(response!.answers[0]!.data).toEqual(Buffer.from([127, 0, 0, 1]));
  });

  it('answers SRV and TXT queries for the service instance', () => {
    const identity = buildIdentity(config, loopback);
    const srv = decodeMessage(
      buildReply(decodeQuery('lannexus2._http._tcp.local', DNS_TYPES.SRV), identity, 'legacy')!,
    )!;
    expect(srv.answers[0]!.type).toBe(DNS_TYPES.SRV);
    expect(srv.answers[0]!.data.readUInt16BE(4)).toBe(5173);

    const txt = decodeMessage(
      buildReply(decodeQuery('lannexus2._http._tcp.local', DNS_TYPES.TXT), identity, 'legacy')!,
    )!;
    expect(txt.answers[0]!.type).toBe(DNS_TYPES.TXT);
  });

  it('answers a PTR query for the service type', () => {
    const identity = buildIdentity(config, loopback);
    const ptr = decodeMessage(
      buildReply(decodeQuery('_http._tcp.local', DNS_TYPES.PTR), identity, 'legacy')!,
    )!;
    expect(ptr.answers[0]!.type).toBe(DNS_TYPES.PTR);
  });

  it('ignores queries for names it does not own', () => {
    const identity = buildIdentity(config, loopback);
    expect(buildReply(decodeQuery('other.local', DNS_TYPES.A), identity, 'legacy')).toBeNull();
    expect(buildReply(decodeQuery('google.com', DNS_TYPES.A), identity, 'legacy')).toBeNull();
  });

  it('shapes legacy, QU and multicast replies correctly', () => {
    const identity = buildIdentity(config, loopback);

    const legacy = decodeMessage(
      buildReply(decodeQuery('lannexus.local', DNS_TYPES.A), identity, 'legacy')!,
    )!;
    expect(legacy.id).toBe(0x1234);
    expect(legacy.questions).toHaveLength(1);
    expect(legacy.answers[0]!.class & DNS_CACHE_FLUSH).toBe(0);
    expect(legacy.answers[0]!.ttl).toBeLessThanOrEqual(LEGACY_TTL_SECONDS);

    const qu = decodeMessage(
      buildReply(decodeQuery('lannexus.local', DNS_TYPES.A), identity, 'qu')!,
    )!;
    expect(qu.id).toBe(0);
    expect(qu.questions).toHaveLength(0);
    expect(qu.answers[0]!.class & DNS_CACHE_FLUSH).not.toBe(0);

    const multicast = decodeMessage(
      buildReply(decodeQuery('lannexus.local', DNS_TYPES.A), identity, 'multicast')!,
    )!;
    expect(multicast.id).toBe(0);
    expect(multicast.questions).toHaveLength(0);
    expect(multicast.answers[0]!.class & DNS_CACHE_FLUSH).not.toBe(0);
  });

  it('suppresses answers already present in the query', () => {
    const identity = buildIdentity(config, loopback);
    const answer = aRecord('lannexus.local', '127.0.0.1', 120);
    const fixed = Buffer.alloc(10);
    fixed.writeUInt16BE(answer.type, 0);
    fixed.writeUInt16BE(answer.class, 2);
    fixed.writeUInt32BE(answer.ttl, 4);
    fixed.writeUInt16BE(answer.data.length, 8);

    const header = Buffer.alloc(12);
    header.writeUInt16BE(0, 0);
    header.writeUInt16BE(0, 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(1, 6);
    const questionTail = Buffer.alloc(4);
    questionTail.writeUInt16BE(DNS_TYPES.A, 0);
    questionTail.writeUInt16BE(DNS_CLASS_IN, 2);

    const packet = Buffer.concat([
      header,
      encodeName('lannexus.local'),
      questionTail,
      encodeName(answer.name),
      fixed,
      answer.data,
    ]);
    const decoded = decodeMessage(packet)!;
    expect(decoded.answerSection).toHaveLength(1);
    expect(buildReply(decoded, identity, 'legacy')).toBeNull();
  });

  it('caps the number of answered questions and answers', () => {
    const identity = buildIdentity(config, loopback);
    const questions = Array.from({ length: 20 }, () => ({
      name: 'lannexus.local',
      type: DNS_TYPES.A,
    }));
    const decoded = decodeMessage(buildQuery(questions))!;
    const reply = buildReply(decoded, identity, 'legacy')!;
    const response = decodeMessage(reply)!;
    expect(response.questions.length).toBeLessThanOrEqual(MAX_ANSWERED_QUESTIONS);
    expect(response.answers.length).toBeLessThanOrEqual(MAX_ANSWERS);
  });

  it('detects a conflicting A record but ignores its own address', () => {
    const identity = buildIdentity(config, loopback);
    const own = buildQuery([{ name: 'lannexus.local', type: DNS_TYPES.A }]);
    own.writeUInt16BE(0x8400, 2);
    expect(detectConflict(decodeMessage(own)!, identity)).toBe(false);

    const conflict = decodeQuery('lannexus.local', DNS_TYPES.A);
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
      client.send(buildQuery([{ name: 'lannexus.local', type: DNS_TYPES.A }]), responder.port, '127.0.0.1');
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

  it('rejects an over-long service instance name', () => {
    expect(() => buildIdentity({ ...config, serviceName: 's'.repeat(240) }, loopback)).toThrow(
      /service name/i,
    );
  });

  it('truncates a response that would exceed the size bound', () => {
    // Labels stay within the 63-octet DNS limit, but the combined names are
    // long enough that eight answers would not fit in one mDNS response.
    const longConfig: MdnsResponderConfig = {
      hostname: 'h'.repeat(58),
      domain: `${'d'.repeat(63)}.${'d'.repeat(63)}.${'d'.repeat(60)}.local`,
      serviceName: 's'.repeat(47),
      servicePort: 5173,
    };
    const identity = buildIdentity(longConfig, loopback);
    expect(identity.hostFqdn).toHaveLength(253);
    expect(identity.serviceFqdn).toHaveLength(253);

    const questions = Array.from({ length: MAX_ANSWERED_QUESTIONS }, () => ({
      name: identity.serviceFqdn,
      type: DNS_TYPES.ANY,
    }));
    const reply = buildReply(decodeMessage(buildQuery(questions))!, identity, 'multicast');

    expect(reply).not.toBeNull();
    expect(reply!.length).toBeLessThanOrEqual(MAX_RESPONSE_BYTES);
    const response = decodeMessage(reply!);
    expect(response).not.toBeNull();
    expect(response!.answers.length).toBeGreaterThan(0);
    // Four ANY questions would produce eight answers without the size bound.
    expect(response!.answers.length).toBeLessThan(MAX_ANSWERS);
  });

  it('caps replies per source with the token bucket', async () => {
    const responder = await startResponder();
    const client = await bindClient();
    const replies: Buffer[] = [];
    client.on('message', (message: Buffer) => replies.push(message));

    try {
      const fixed = Date.now();
      const clock = spyOn(Date, 'now').mockReturnValue(fixed);
      try {
        for (let i = 0; i < RATE_LIMIT_CAPACITY + 2; i++) {
          client.send(
            buildQuery([{ name: 'lannexus.local', type: DNS_TYPES.A }]),
            responder.port,
            '127.0.0.1',
          );
        }
        // Frozen time keeps the bucket from refilling during the burst.
        await Bun.sleep(250);
        expect(replies).toHaveLength(RATE_LIMIT_CAPACITY);
      } finally {
        clock.mockRestore();
      }
    } finally {
      client.close();
      await responder.close();
    }
  });

  it('enforces the global reply cap across sources', async () => {
    const responder = await startResponder();
    const sources = ['127.0.0.1', '127.0.0.2', '127.0.0.3', '127.0.0.4'];
    const clients = await Promise.all(sources.map((address) => bindClient(address)));
    const replies: Buffer[] = [];
    for (const client of clients) {
      client.on('message', (message: Buffer) => replies.push(message));
    }

    try {
      const fixed = Date.now();
      const clock = spyOn(Date, 'now').mockReturnValue(fixed);
      try {
        // Four sources times eight queries exceeds the per-source capacity of
        // ten only through the shared global cap of thirty.
        for (const client of clients) {
          for (let i = 0; i < 8; i++) {
            client.send(
              buildQuery([{ name: 'lannexus.local', type: DNS_TYPES.A }]),
              responder.port,
              '127.0.0.1',
            );
          }
        }
        await Bun.sleep(250);
        expect(replies).toHaveLength(RATE_LIMIT_GLOBAL_PER_SECOND);
      } finally {
        clock.mockRestore();
      }
    } finally {
      for (const client of clients) client.close();
      await responder.close();
    }
  });

  it('resolves close on a normal and a second call', async () => {
    const responder = await startResponder();
    await responder.close();
    await expect(responder.close()).resolves.toBeUndefined();
  });

  it('resolves close when the socket is already closed', async () => {
    const responder = await startResponder();
    const closed = once(responder.socket, 'close');
    responder.socket.close();
    await closed;

    await expect(responder.close()).resolves.toBeUndefined();
  });

  it('rejects an occupied port and leaves no socket behind', async () => {
    const occupier = createSocket('udp4');
    await bindUdp(occupier, 0, '0.0.0.0');
    const port = (occupier.address() as { port: number }).port;

    try {
      await expect(startResponder({ port })).rejects.toThrow();
    } finally {
      const closed = once(occupier, 'close');
      occupier.close();
      await closed;
    }

    // The failed attempt must not have left a socket bound to the port. This
    // probe deliberately does not set reuseAddr.
    const probe = createSocket('udp4');
    await bindUdp(probe, port, '0.0.0.0');
    const probeClosed = once(probe, 'close');
    probe.close();
    await probeClosed;
  });
});
