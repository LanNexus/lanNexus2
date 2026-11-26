// mDNS/DNS-SD constants. The responder advertises a single host name and an
// optional _http._tcp service on the LAN without any host-level daemon.

export const MDNS_PORT = 5353;
export const MDNS_GROUP = '224.0.0.251';

export const DNS_TYPES = {
  A: 1,
  PTR: 12,
  TXT: 16,
  AAAA: 28,
  SRV: 33,
  ANY: 255,
} as const;

export const DNS_CLASS_IN = 1;

// RFC 6762 cache-flush bit: set on records unique to this host/service.
export const DNS_CACHE_FLUSH = 0x8000;

export const MDNS_DEFAULT_TTL_SECONDS = 120;
export const MDNS_ANNOUNCE_COUNT = 3;
export const MDNS_ANNOUNCE_INTERVAL_MS = 1000;

// Anti-amplification limits. mDNS is trusted-LAN, but a bounded responder must
// not turn a small query into a large reflection.
export const RATE_LIMIT_CAPACITY = 10;
export const RATE_LIMIT_REFILL_PER_SECOND = 4;
export const RATE_LIMIT_GLOBAL_PER_SECOND = 30;

export const MAX_PACKET_BYTES = 4096;

// Response bounding. mDNS responses should fit one MTU; more importantly a
// query must not be able to force an unbounded reply.
export const MAX_ANSWERED_QUESTIONS = 4;
export const MAX_ANSWERS = 8;
export const MAX_RESPONSE_BYTES = 1232;

// Legacy unicast (source port != 5353) is a one-shot DNS query, not mDNS.
export const LEGACY_TTL_SECONDS = 10;
