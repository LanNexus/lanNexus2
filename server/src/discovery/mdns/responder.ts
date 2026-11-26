import { createSocket, type Socket } from 'node:dgram';
import { logger } from '@/shared/utils/logger';
import {
  DNS_CACHE_FLUSH,
  DNS_TYPES,
  LEGACY_TTL_SECONDS,
  MDNS_ANNOUNCE_COUNT,
  MDNS_ANNOUNCE_INTERVAL_MS,
  MDNS_DEFAULT_TTL_SECONDS,
  MDNS_GROUP,
  MDNS_PORT,
  MAX_ANSWERS,
  MAX_ANSWERED_QUESTIONS,
  MAX_PACKET_BYTES,
  MAX_RESPONSE_BYTES,
  RATE_LIMIT_CAPACITY,
  RATE_LIMIT_GLOBAL_PER_SECOND,
  RATE_LIMIT_REFILL_PER_SECOND,
} from './constants';
import {
  aRecord,
  decodeMessage,
  encodeResponse,
  isNameEqual,
  ptrRecord,
  srvRecord,
  txtRecord,
  type DnsMessage,
  type DnsQuestion,
  type DnsRecord,
} from './dns-codec';
import {
  detectContainerNetwork,
  selectMdnsInterface,
  type MdnsInterface,
} from './interface';

export interface MdnsResponderConfig {
  hostname: string;
  domain: string;
  serviceName: string;
  servicePort: number;
  /** Optional interface name or IPv4 address override. */
  interfaceHint?: string;
  serviceType?: string;
  serviceProtocol?: 'tcp' | 'udp';
  ttlSeconds?: number;
}

export interface MdnsIdentity {
  hostFqdn: string;
  serviceFqdn: string;
  serviceTypeFqdn: string;
  serviceEnumerationFqdn: string;
  servicePort: number;
  ttlSeconds: number;
  address: string;
  txt: string[];
}

export interface MdnsResponder {
  readonly socket: Socket;
  readonly iface: MdnsInterface;
  readonly identity: MdnsIdentity;
  readonly port: number;
  announce(): void;
  close(): Promise<void>;
}

export interface StartMdnsOptions {
  /** Defaults to 5353. Tests pass 0 for an ephemeral port. */
  port?: number;
  /** Interface to use; `null` forces auto-selection to fail (tests). */
  iface?: MdnsInterface | null;
  /** Disable multicast membership/announcements (tests, unicast-only). */
  multicast?: boolean;
}

/**
 * - `multicast`: ordinary mDNS response (id 0, no question, cache-flush set).
 * - `qu`: unicast-response question (id 0, no question, cache-flush set).
 * - `legacy`: one-shot query from a non-5353 source port (echo question/id,
 *   no cache-flush, short TTL).
 */
export type MdnsReplyMode = 'multicast' | 'qu' | 'legacy';

export function buildIdentity(config: MdnsResponderConfig, iface: MdnsInterface): MdnsIdentity {
  const domain = config.domain.toLowerCase();
  const serviceType = config.serviceType ?? 'http';
  const serviceProtocol = config.serviceProtocol ?? 'tcp';

  const hostFqdn = `${config.hostname.toLowerCase()}.${domain}`;
  const serviceFqdn = `${config.serviceName}._${serviceType}._${serviceProtocol}.${domain}`;

  // DNS names are limited to 255 octets on the wire.
  if (hostFqdn.length > 253) throw new Error('mDNS host name exceeds the 253-octet DNS limit');
  if (serviceFqdn.length > 253) {
    throw new Error('mDNS service name exceeds the 253-octet DNS limit');
  }

  return {
    hostFqdn,
    serviceFqdn,
    serviceTypeFqdn: `_${serviceType}._${serviceProtocol}.${domain}`,
    serviceEnumerationFqdn: `_services._dns-sd._udp.${domain}`,
    servicePort: config.servicePort,
    ttlSeconds: config.ttlSeconds ?? MDNS_DEFAULT_TTL_SECONDS,
    address: iface.address,
    txt: [`port=${config.servicePort}`],
  };
}

function answersForQuestion(question: DnsQuestion, identity: MdnsIdentity): DnsRecord[] {
  const ttl = identity.ttlSeconds;

  if (isNameEqual(question.name, identity.hostFqdn)) {
    if (question.type === DNS_TYPES.A || question.type === DNS_TYPES.ANY) {
      return [aRecord(identity.hostFqdn, identity.address, ttl)];
    }
    return [];
  }

  if (isNameEqual(question.name, identity.serviceTypeFqdn)) {
    if (question.type === DNS_TYPES.PTR || question.type === DNS_TYPES.ANY) {
      return [ptrRecord(identity.serviceTypeFqdn, identity.serviceFqdn, ttl)];
    }
    return [];
  }

  if (isNameEqual(question.name, identity.serviceFqdn)) {
    const answers: DnsRecord[] = [];
    if (question.type === DNS_TYPES.SRV || question.type === DNS_TYPES.ANY) {
      answers.push(srvRecord(identity.serviceFqdn, identity.hostFqdn, identity.servicePort, ttl));
    }
    if (question.type === DNS_TYPES.TXT || question.type === DNS_TYPES.ANY) {
      answers.push(txtRecord(identity.serviceFqdn, identity.txt, ttl));
    }
    return answers;
  }

  if (isNameEqual(question.name, identity.serviceEnumerationFqdn)) {
    if (question.type === DNS_TYPES.PTR || question.type === DNS_TYPES.ANY) {
      return [ptrRecord(identity.serviceEnumerationFqdn, identity.serviceTypeFqdn, ttl)];
    }
    return [];
  }

  return [];
}

/** RFC 6762 section 7.1 known-answer suppression. */
function isKnownAnswer(section: DnsRecord[], answer: DnsRecord, ttl: number): boolean {
  return section.some(
    (known) =>
      known.type === answer.type &&
      (known.class & 0x7fff) === (answer.class & 0x7fff) &&
      isNameEqual(known.name, answer.name) &&
      known.ttl >= ttl / 2 &&
      known.data.equals(answer.data),
  );
}

/**
 * Build a response for a decoded query. Returns null when the query is not for
 * a name we own, which is the anti-amplification guarantee. The number of
 * answered questions and the response size are both capped.
 */
export function buildReply(
  message: DnsMessage,
  identity: MdnsIdentity,
  mode: MdnsReplyMode,
): Buffer | null {
  const questions = message.questions.slice(0, MAX_ANSWERED_QUESTIONS);
  const answers: DnsRecord[] = [];

  for (const question of questions) {
    for (const answer of answersForQuestion(question, identity)) {
      if (isKnownAnswer(message.answerSection, answer, identity.ttlSeconds)) continue;
      answers.push(answer);
      if (answers.length >= MAX_ANSWERS) break;
    }
    if (answers.length >= MAX_ANSWERS) break;
  }

  if (answers.length === 0) return null;

  const finalAnswers: DnsRecord[] =
    mode === 'legacy'
      ? answers.map((answer) => ({
          ...answer,
          class: answer.class & ~DNS_CACHE_FLUSH,
          ttl: Math.min(answer.ttl, LEGACY_TTL_SECONDS),
        }))
      : answers;

  const encode = (records: DnsRecord[]) =>
    encodeResponse({
      id: mode === 'legacy' ? message.id : 0,
      questions: mode === 'legacy' ? questions : [],
      answers: records,
    });

  let response = encode(finalAnswers);
  while (response.length > MAX_RESPONSE_BYTES && finalAnswers.length > 1) {
    finalAnswers.pop();
    response = encode(finalAnswers);
  }
  if (response.length > MAX_RESPONSE_BYTES) return null;

  return response;
}

/**
 * Passive conflict detection. We never probe or rename (RFC 6762 would);
 * another host answering our name is logged so the operator can change
 * MDNS_HOSTNAME.
 */
export function detectConflict(message: DnsMessage, identity: MdnsIdentity): boolean {
  for (const answer of message.answers) {
    if (answer.ttl === 0) continue;
    if (!isNameEqual(answer.name, identity.hostFqdn) || answer.type !== DNS_TYPES.A) continue;
    if (answer.data.length !== 4) return true;

    const address = `${answer.data[0]}.${answer.data[1]}.${answer.data[2]}.${answer.data[3]}`;
    if (address !== identity.address) return true;
  }
  return false;
}

interface Bucket {
  tokens: number;
  last: number;
}

/** Small token bucket: per-source plus a global cap. */
class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private globalTokens = RATE_LIMIT_GLOBAL_PER_SECOND;
  private globalLast = Date.now();

  constructor(
    private readonly capacity = RATE_LIMIT_CAPACITY,
    private readonly refillPerSecond = RATE_LIMIT_REFILL_PER_SECOND,
  ) {}

  allow(source: string): boolean {
    const now = Date.now();
    this.refillGlobal(now);
    if (this.globalTokens < 1) return false;

    const bucket = this.buckets.get(source) ?? { tokens: this.capacity, last: now };
    const elapsed = (now - bucket.last) / 1000;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillPerSecond);
    bucket.last = now;

    if (bucket.tokens < 1) {
      this.buckets.set(source, bucket);
      return false;
    }

    bucket.tokens -= 1;
    this.buckets.set(source, bucket);
    this.globalTokens -= 1;
    this.prune(now);
    return true;
  }

  private refillGlobal(now: number): void {
    const elapsed = (now - this.globalLast) / 1000;
    this.globalTokens = Math.min(
      RATE_LIMIT_GLOBAL_PER_SECOND,
      this.globalTokens + elapsed * RATE_LIMIT_GLOBAL_PER_SECOND,
    );
    this.globalLast = now;
  }

  private prune(now: number): void {
    if (this.buckets.size < 64) return;
    for (const [source, bucket] of this.buckets) {
      if (now - bucket.last > 60_000) this.buckets.delete(source);
    }
  }
}

export async function startMdnsResponder(
  config: MdnsResponderConfig,
  options: StartMdnsOptions = {},
): Promise<MdnsResponder> {
  const iface =
    options.iface === undefined ? (await selectMdnsInterface(config.interfaceHint)) : options.iface;
  if (!iface) throw new Error('no suitable LAN interface for mDNS');

  const identity = buildIdentity(config, iface);
  const port = options.port ?? MDNS_PORT;
  const multicast = options.multicast ?? true;

  const socket = createSocket({ type: 'udp4', reuseAddr: true });
  const rateLimiter = new RateLimiter();
  const timers: ReturnType<typeof setTimeout>[] = [];
  let closed = false;
  let lastConflictWarn = 0;

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      socket.off('listening', onListening);
      try {
        socket.close();
      } catch {
        // Never bound.
      }
      reject(error);
    };
    const onListening = () => {
      socket.off('error', onError);
      resolve();
    };
    socket.once('error', onError);
    socket.once('listening', onListening);
    socket.bind(port, '0.0.0.0');
  });

  // `port: 0` asks the OS for an ephemeral port; report the real one.
  const boundPort = (socket.address() as { port: number }).port;

  if (multicast) {
    try {
      socket.setMulticastTTL(1);
      socket.setMulticastLoopback(true);
      try {
        socket.setMulticastInterface(iface.address);
      } catch (error) {
        logger.warn('mDNS could not pin the multicast interface; using the OS default', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      try {
        socket.addMembership(MDNS_GROUP, iface.address);
      } catch {
        // Some platforms reject the interface argument; the default interface
        // is the correct fallback for a single-NIC host.
        socket.addMembership(MDNS_GROUP);
      }
    } catch (error) {
      try {
        socket.close();
      } catch {
        // Ignore.
      }
      throw error;
    }
  }

  const send = (buffer: Buffer, destPort: number, destAddress: string): void => {
    if (closed) return;
    try {
      socket.send(buffer, destPort, destAddress, (error) => {
        if (error && !closed) {
          logger.error('mDNS send failed', { error: error.message });
        }
      });
    } catch (error) {
      if (!closed) {
        logger.error('mDNS send failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  const announce = (): void => {
    if (closed || !multicast) return;
    try {
      send(announcement(identity), MDNS_PORT, MDNS_GROUP);
    } catch (error) {
      logger.error('mDNS announcement failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  socket.on('message', (message: Buffer, rinfo) => {
    if (closed) return;
    if (message.length < 12 || message.length > MAX_PACKET_BYTES) return;

    try {
      const decoded = decodeMessage(message);
      if (!decoded) return;

      // Incoming responses are only useful for passive conflict detection.
      if ((decoded.flags & 0x8000) !== 0) {
        if (detectConflict(decoded, identity)) {
          const now = Date.now();
          if (now - lastConflictWarn > 60_000) {
            lastConflictWarn = now;
            logger.warn(
              'mDNS name conflict detected; set a unique MDNS_HOSTNAME for each server',
              { host: identity.hostFqdn },
            );
          }
        }
        return;
      }

      const opcode = (decoded.flags >> 11) & 0x0f;
      if (opcode !== 0) return;
      if (decoded.questions.length === 0) return;
      if (!rateLimiter.allow(rinfo.address)) return;

      const wantsUnicast = decoded.questions.some((question) => (question.class & 0x8000) !== 0);
      const mode: MdnsReplyMode =
        rinfo.port !== MDNS_PORT ? 'legacy' : wantsUnicast ? 'qu' : 'multicast';
      const reply = buildReply(decoded, identity, mode);
      if (!reply) return;

      if (mode === 'multicast') {
        send(reply, MDNS_PORT, MDNS_GROUP);
      } else {
        send(reply, rinfo.port, rinfo.address);
      }
    } catch (error) {
      // A malformed packet must never take down the API.
      logger.debug('mDNS query handling failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  socket.on('error', (error) => {
    if (!closed) logger.error('mDNS socket error', { error: error.message });
  });

  if (multicast) {
    for (let i = 0; i < MDNS_ANNOUNCE_COUNT; i++) {
      const timer = setTimeout(announce, i * MDNS_ANNOUNCE_INTERVAL_MS);
      timer.unref?.();
      timers.push(timer);
    }
  }

  const network = detectContainerNetwork(iface);
  if (network.inContainer && network.bridge) {
    logger.warn(
      'mDNS selected a container bridge interface; multicast will not reach the LAN. ' +
        'Use --network host or a macvlan network, or set MDNS_INTERFACE.',
      { interface: iface.name, address: iface.address },
    );
  }

  logger.info('mDNS responder listening', {
    interface: iface.name,
    address: iface.address,
    host: identity.hostFqdn,
    service: identity.serviceFqdn,
    port: boundPort,
  });

  const close = (): Promise<void> =>
    new Promise((resolve) => {
      if (closed) {
        resolve();
        return;
      }
      closed = true;
      for (const timer of timers) clearTimeout(timer);

      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      socket.once('close', finish);
      // Never leave the caller hanging if the socket is already gone.
      setTimeout(finish, 1000).unref?.();

      try {
        if (multicast) {
          // Best-effort goodbye (TTL 0) so caches expire immediately.
          socket.send(announcement(identity, 0), MDNS_PORT, MDNS_GROUP, () => {
            try {
              socket.dropMembership(MDNS_GROUP, iface.address);
            } catch {
              // Already dropped or unsupported.
            }
            try {
              socket.close();
            } catch {
              finish();
            }
          });
        } else {
          try {
            socket.close();
          } catch {
            finish();
          }
        }
      } catch {
        finish();
      }
    });

  return { socket, iface, identity, port: boundPort, announce, close };
}

function announcement(identity: MdnsIdentity, ttl = identity.ttlSeconds): Buffer {
  return encodeResponse({
    id: 0,
    questions: [],
    answers: [
      aRecord(identity.hostFqdn, identity.address, ttl),
      ptrRecord(identity.serviceTypeFqdn, identity.serviceFqdn, ttl),
      ptrRecord(identity.serviceEnumerationFqdn, identity.serviceTypeFqdn, ttl),
      srvRecord(identity.serviceFqdn, identity.hostFqdn, identity.servicePort, ttl),
      txtRecord(identity.serviceFqdn, identity.txt, ttl),
    ],
  });
}
