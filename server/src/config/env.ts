import { z } from 'zod';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { bundledAssetsRoot } from '@/config/standalone';
import { cloudTokenSchema, cloudUrlSchema } from '@/modules/cloud/cloud.validation';
import { identitySecret } from '@lannexus/cloud-identity';

// Optional env vars may be set to an empty string in .env. Treat those as
// absent so derived defaults can take over.
const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().url().optional(),
);

const optionalOrigin = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().url().or(z.literal('*')).optional(),
);

const optionalNumber = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.coerce.number().int().positive().optional(),
);

const optionalBoolean = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value === true || value === 'true' || value === '1'),
  z.boolean().optional(),
);

const emptyToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).max(255).optional(),
);

const optionalPort = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(65535).optional(),
);

// A single DNS label, used for the mDNS host name.
const hostnameLabel = z
  .string()
  .trim()
  .min(1)
  .max(63)
  .regex(
    /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/,
    'must be a single DNS label (letters, digits, hyphens; no leading/trailing hyphen)',
  );

// A dotted DNS name, used for the mDNS domain.
const dnsName = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(
    /^(?:[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/,
    'must be a dotted DNS name',
  );

// The DNS-SD instance name becomes one DNS label, so it must not produce an
// empty label (leading/trailing/consecutive dots).
const serviceInstanceName = z
  .string()
  .trim()
  .min(1)
  .max(63)
  .regex(/^[^.].*[^.]$|^[^.]$/, 'must not start or end with a dot')
  .refine((value) => !value.includes('..'), 'must not contain empty labels');

const bytes = (defaultValue: number) => z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(defaultValue),
);

// Finite timers must fit JavaScript's signed 32-bit millisecond timer range.
const transferTimeout = (defaultValue: number) => z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.coerce.number().int().min(1000).max(2147483647).default(defaultValue),
);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),
  LAN_NEXUS_ROOT: z.string().min(1).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(bundledAssetsRoot ? 80 : 3000),
  API_PREFIX: z.string().startsWith('/').default('/api/v1'),
  SERVER_NAME: z.string().trim().min(1).max(255).default('LAN Nexus Server'),
  UDP_DISCOVERY_ENABLED: optionalBoolean.default(true),
  MCP_BLOCKLY_TOKEN: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().min(32).max(512).optional(),
  ),
  CLOUD_URL: z.preprocess(emptyToUndefined, cloudUrlSchema.optional()),
  CLOUD_PUSH_TOKEN: z.preprocess(emptyToUndefined, cloudTokenSchema.optional()),
  CLOUD_IDENTITY_URL: z.preprocess(emptyToUndefined, cloudUrlSchema.optional()),
  CLOUD_IDENTITY_TOKEN: z.preprocess(emptyToUndefined, identitySecret.optional()),

  // mDNS/DNS-SD responder. Advertises <MDNS_HOSTNAME>.<MDNS_DOMAIN> on the LAN
  // so devices can reach the app at http://<MDNS_HOSTNAME>.local:<client port>.
  MDNS_ENABLED: optionalBoolean.default(true),
  MDNS_HOSTNAME: z.preprocess(emptyToUndefined, hostnameLabel).default('lannexus'),
  MDNS_DOMAIN: z.preprocess(emptyToUndefined, dnsName).default('local'),
  MDNS_INTERFACE: optionalString,
  MDNS_SERVICE_NAME: z.preprocess(emptyToUndefined, serviceInstanceName).default('lanNexus2'),
  MDNS_SERVICE_PORT: optionalPort,
  HTTP_TRANSFER_TIMEOUT_MS: transferTimeout(21600000),
  ARCHIVE_UPLOAD_MAX_BYTES: bytes(53687091200),
  LIBRARY_URL_IMPORT_MAX_BYTES: bytes(53687091200),
  SERVER_IMPORT_MAX_BYTES: bytes(68719476736),

  // SQLite database file. Relative paths are resolved against the server/
  // directory so the process works regardless of the current working
  // directory. The special value ':memory:' is passed through untouched.
  DATABASE_PATH: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().min(1).default('./data/lannexus2.db'),
  ),

  // Canonical public URL. FRONTEND_URL and CORS_ORIGIN can override it.
  APP_URL: optionalUrl,
  CORS_ORIGIN: optionalOrigin,
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  FRONTEND_URL: optionalUrl,

  IGDB_HTTP_TIMEOUT_MS: optionalNumber.default(10000),
  // Timeout for RAWG / SteamGridDB / Steam Store finder requests
  FINDER_HTTP_TIMEOUT_MS: optionalNumber.default(5000),

  DICEBEAR_LOGO_URL: z.string().url().optional(),

  // Remote repo imports
  REPO_HTTP_TIMEOUT_MS: optionalNumber.default(15000),
  REPO_IMPORT_TIMEOUT_MS: transferTimeout(21600000),
  REPO_IMPORT_MAX_BYTES: bytes(68719476736),
  REPO_IMPORT_MAX_ENTRY_BYTES: bytes(68719476736),
  REPO_IMPORT_MAX_TOTAL_BYTES: bytes(68719476736),
  REPO_IMPORT_MAX_ENTRIES: optionalNumber.default(1000),
  REPO_SSRF_DENY_PRIVATE: optionalBoolean.default(false),

  // Streaming game/server exports uploaded to a registered repo.
  REPO_UPLOAD_TIMEOUT_MS: transferTimeout(21600000),
  REPO_UPLOAD_MAX_BYTES: bytes(68719476736),

  // GameDig server status queries
  GAMEDIG_TIMEOUT_MS: optionalNumber.default(15000),
  GAMEDIG_CACHE_TTL_MS: optionalNumber.default(10000),
  GAMEDIG_SSRF_DENY_PRIVATE: optionalBoolean.default(true),

  // Game server lifecycle (central server -> agent HTTP API)
  // Fallback port for agents that do not have api_port set.
  AGENT_API_PORT: optionalNumber.default(3001),
  // Base URL agents use to download archives. Must be reachable from agents.
  AGENT_ACCESS_URL: optionalUrl,
  // Timeout for outbound install/start/stop triggers.
  AGENT_HTTP_TIMEOUT_MS: optionalNumber.default(5000),
  // An agent with no contact (WebSocket message, protocol pong, or
  // agent-authenticated HTTP request) for this long is marked offline.
  AGENT_HEARTBEAT_TIMEOUT_MS: optionalNumber.default(90000),
  // A server stuck in "starting" longer than this is reset by get-or-start.
  SERVER_STARTING_TIMEOUT_MS: optionalNumber.default(120000),
});

function sourcePortFallback(): string | undefined {
  if (bundledAssetsRoot || process.execArgv.some(
    (arg) => arg === '--no-env-file' || arg === '--env-file' || arg.startsWith('--env-file='),
  )) return undefined;

  // Bun loads server/.env when launched from server/. The repository file
  // supplies a shared port only if Bun hasn't already loaded one.
  const rootEnv = path.resolve(import.meta.dir, '../../..', '.env');
  if (existsSync(rootEnv)) return parseEnv(readFileSync(rootEnv, 'utf8')).PORT;
}

const parsed = envSchema.safeParse({
  ...process.env,
  PORT: process.env.PORT ?? sourcePortFallback(),
});

if (!parsed.success) {
  console.error('Invalid environment variables:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const data = parsed.data;

const executableRoot = path.dirname(process.execPath);
const packagedRoot = existsSync(path.join(executableRoot, 'client', 'index.html'))
  ? executableRoot
  : path.resolve(import.meta.dir, '..', '..');

/** Source runs use server/; packaged builds use the directory beside the executable. */
export const APP_ROOT = data.LAN_NEXUS_ROOT
  ? path.resolve(data.LAN_NEXUS_ROOT)
  : packagedRoot;

export const APP_ASSET_ROOT = bundledAssetsRoot ?? APP_ROOT;

const databasePath =
  data.DATABASE_PATH === ':memory:'
    ? ':memory:'
    : path.isAbsolute(data.DATABASE_PATH)
      ? data.DATABASE_PATH
      : path.resolve(APP_ROOT, data.DATABASE_PATH);

const apiUrl = new URL(`http://localhost:${data.PORT}`).origin;
const appUrl = data.APP_URL ?? (bundledAssetsRoot ? apiUrl : 'http://localhost:5173');

export const env = Object.freeze({
  ...data,
  MDNS_SERVICE_PORT: data.MDNS_SERVICE_PORT ?? (bundledAssetsRoot ? data.PORT : 5173),
  DATABASE_PATH: databasePath,
  APP_URL: appUrl,
  FRONTEND_URL: data.FRONTEND_URL ?? appUrl,
  CORS_ORIGIN: data.CORS_ORIGIN ?? (data.APP_URL ? appUrl : '*'),
  // Agents download archives straight from the API server, not the client.
  AGENT_ACCESS_URL: data.AGENT_ACCESS_URL ?? apiUrl,
});
export type Env = typeof env;
