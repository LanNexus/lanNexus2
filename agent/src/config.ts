import { hostname, networkInterfaces } from 'node:os';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isStandalone, protectDataDirectory } from './core/platform';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import packageJson from '../package.json';

export const VERSION: string = packageJson.version;

declare const LANNEXUS_AGENT_TRUSTED_LAN: boolean;
const trustedLanBuild = typeof LANNEXUS_AGENT_TRUSTED_LAN !== 'undefined' && LANNEXUS_AGENT_TRUSTED_LAN;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

export interface AgentConfig {
  /** Normalized base URL of the central server, without a trailing slash. */
  server: string;
  /** Port the agent HTTP API listens on. */
  port: number;
  /** Name registered with the server. */
  name: string;
  /** Bearer token supplied on the CLI or through the environment, if any. */
  token: string | null;
  /** Permit lifecycle execution over the controller's insecure ws transport. */
  allowInsecureExecution?: boolean;
  steamcmdPath?: string;
  umuDesktopDisplay?: boolean;
  /** LAN IP reported to the server. */
  ip: string;
  /** Heartbeat interval in milliseconds. */
  interval: number;
  /** Minimum log level. */
  logLevel: LogLevel;
  /** Directory holding state, jobs, and logs. */
  dataDir: string;
  /** Source package directory or directory containing the standalone executable. */
  root: string;
}

type StartupConfig = Omit<AgentConfig, 'server'> & {
  server: string | null;
  serverSource: 'configured' | 'saved' | 'discovery';
};

export interface AgentState {
  serverUrl: string;
  token: string | null;
  agentId: number | null;
  name: string;
}

export const DEFAULT_PORT = 3001;
export const DEFAULT_INTERVAL = 15_000;
export const DEFAULT_LOG_LEVEL: LogLevel = 'info';
export const INFO_INTERVAL_MS = 60_000;

const commandName = trustedLanBuild ? 'lannexus-agent-lan' : isStandalone ? 'lannexus-agent' : 'bun run start --';

export const CONFIG_HELP = `Usage: ${commandName} [options]

  --server <url>
      Set the controller URL. Environment: AGENT_SERVER.
      If omitted, use the saved controller or discover one by LAN broadcast.

  --allow-insecure-execution[=true|false]
      Allow lifecycle scripts over the controller WebSocket when it uses HTTP.
      Default: ${trustedLanBuild}. Environment: AGENT_ALLOW_INSECURE_EXECUTION.
      HTTPS permits execution by default, regardless of this setting.
      The agent HTTP API never executes lifecycle scripts.
  --steamcmd-path <absolute-path>
      SteamCMD executable for anonymous installs. Environment: AGENT_STEAMCMD_PATH.
  --umu-desktop-display[=true|false]
      Allow Linux UMU server starts to use this agent's desktop display.
      Default: false. Environment: AGENT_UMU_DESKTOP_DISPLAY.`;

/** Source package directory or directory containing the standalone executable. */
export function projectRoot(): string {
  return isStandalone ? dirname(process.execPath) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

/**
 * Parse `--key value` and `--key=value` arguments into a map. Arguments without
 * a value are stored with an empty string.
 */
export function parseArgs(argv: readonly string[]): Map<string, string> {
  const args = new Map<string, string>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined || !arg.startsWith('--')) continue;

    const body = arg.slice(2);
    if (body === '') continue;

    const equals = body.indexOf('=');
    if (equals !== -1) {
      const key = body.slice(0, equals);
      if (key !== '') args.set(key, body.slice(equals + 1));
      continue;
    }

    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      args.set(body, next);
      i += 1;
    } else {
      args.set(body, '');
    }
  }

  return args;
}

function readString(args: Map<string, string>, key: string, envKey: string): string | undefined {
  const fromArgs = args.get(key);
  if (fromArgs !== undefined && fromArgs.trim() !== '') return fromArgs.trim();

  const fromEnv = process.env[envKey];
  if (fromEnv !== undefined && fromEnv.trim() !== '') return fromEnv.trim();

  return undefined;
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  label: string,
  min: number,
  max: number,
): number {
  if (value === undefined) return fallback;

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${label}: "${value}" (expected an integer between ${min} and ${max})`);
  }
  return parsed;
}

function readBoolean(args: Map<string, string>, key: string, envKey: string, fallback: boolean): boolean {
  const fromArgs = args.get(key);
  // parseArgs represents a bare boolean flag as an empty string.
  if (fromArgs === '') return true;
  const raw = fromArgs ?? process.env[envKey];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = raw.trim().toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`Invalid ${key}: "${raw}" (expected true or false)`);
}

/**
 * Resolve the agent configuration from CLI arguments, environment variables,
 * and defaults. CLI arguments win over environment variables.
 */
export function resolveConfig(argv: readonly string[]): StartupConfig {
  const args = parseArgs(argv);
  if (args.has('help')) throw new Error(CONFIG_HELP);
  const root = projectRoot();

  const serverRaw = readString(args, 'server', 'AGENT_SERVER');
  if (serverRaw === undefined && args.has('server')) {
    throw new Error('--server requires a controller URL');
  }

  const dataDirRaw = readString(args, 'data-dir', 'AGENT_DATA_DIR');
  const steamcmdPath = readString(args, 'steamcmd-path', 'AGENT_STEAMCMD_PATH');
  if (args.has('steamcmd-path') && !args.get('steamcmd-path')?.trim()) {
    throw new Error('Invalid steamcmd-path: expected an absolute executable path');
  }
  if (steamcmdPath !== undefined && !isAbsolute(steamcmdPath)) {
    throw new Error('Invalid steamcmd-path: expected an absolute executable path');
  }
  const dataDir = dataDirRaw === undefined
    ? join(root, 'data')
    : isAbsolute(dataDirRaw)
      ? dataDirRaw
      : resolve(root, dataDirRaw);

  const savedUrl = loadState(dataDir)?.serverUrl;
  const savedServer = savedUrl && /^https?:\/\//i.test(savedUrl) && URL.canParse(savedUrl) ? savedUrl : null;
  const configuredServer = serverRaw === undefined ? null : serverBaseUrl(serverRaw);
  // Reuse the saved spelling when the endpoint is unchanged (for example,
  // discovery saved an explicit :80). Identity and installed state use it as a key.
  const server = configuredServer === null || (savedServer && serverBaseUrl(savedServer) === configuredServer)
    ? savedServer
    : configuredServer;
  const token = readString(args, 'token', 'AGENT_TOKEN') ?? null;
  if (server === null && token !== null) {
    throw new Error('Set --server or AGENT_SERVER when supplying a token without a saved controller');
  }

  const logLevelRaw = readString(args, 'log-level', 'LOG_LEVEL') ?? DEFAULT_LOG_LEVEL;
  if (!LOG_LEVELS.includes(logLevelRaw as LogLevel)) {
    throw new Error(`Invalid log level: "${logLevelRaw}" (expected one of ${LOG_LEVELS.join(', ')})`);
  }

  return {
    server,
    serverSource: serverRaw !== undefined ? 'configured' : server === null ? 'discovery' : 'saved',
    port: parseInteger(readString(args, 'port', 'AGENT_PORT'), DEFAULT_PORT, 'port', 1, 65_535),
    name: readString(args, 'name', 'AGENT_NAME') ?? hostname(),
    token,
    allowInsecureExecution: readBoolean(args, 'allow-insecure-execution', 'AGENT_ALLOW_INSECURE_EXECUTION', trustedLanBuild),
    steamcmdPath,
    umuDesktopDisplay: readBoolean(args, 'umu-desktop-display', 'AGENT_UMU_DESKTOP_DISPLAY', false),
    ip: readString(args, 'ip', 'AGENT_IP') ?? detectLanIp(),
    interval: parseInteger(
      readString(args, 'interval', 'AGENT_INTERVAL'),
      DEFAULT_INTERVAL,
      'interval',
      1_000,
      3_600_000,
    ),
    logLevel: logLevelRaw as LogLevel,
    dataDir,
    root,
  };
}

/**
 * Add `http://` when no protocol is present, use standard HTTP/HTTPS ports
 * when none is specified, and strip trailing slashes.
 */
export function serverBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') return trimmed;

  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    return withProtocol.replace(/\/+$/, '');
  }

  // Keep any path, but drop the trailing slash.
  return parsed.toString().replace(/\/+$/, '');
}

/** Derive the agent WebSocket URL from a normalized server base URL. */
export function wsUrlFromBase(base: string): string {
  const url = new URL(base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/ws/agent';
  url.search = '';
  url.hash = '';
  return url.toString();
}

/** First non-internal IPv4 address, falling back to loopback. */
export function detectLanIp(): string {
  const interfaces = networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    const infos = interfaces[name];
    if (infos === undefined) continue;
    for (const info of infos) {
      if (info.internal) continue;
      if (info.family === 'IPv4') return info.address;
    }
  }
  return '127.0.0.1';
}

/** Human-readable operating system label used in registration. */
export function platformLabel(): string {
  switch (process.platform) {
    case 'win32':
      return 'windows';
    case 'darwin':
      return 'macos';
    default:
      return process.platform;
  }
}

export function stateFilePath(dataDir: string): string {
  return join(dataDir, 'agent.json');
}

export function ensureDataDir(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  protectDataDirectory(dataDir);
}

/** Load the persisted agent state, returning null when absent or invalid. */
export function loadState(dataDir: string): AgentState | null {
  const file = stateFilePath(dataDir);
  if (!existsSync(file)) return null;

  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

    const record = parsed as Record<string, unknown>;
    return {
      serverUrl: typeof record.serverUrl === 'string' ? record.serverUrl : '',
      token: typeof record.token === 'string' ? record.token : null,
      agentId: typeof record.agentId === 'number' && Number.isInteger(record.agentId)
        ? record.agentId
        : null,
      name: typeof record.name === 'string' ? record.name : '',
    };
  } catch {
    return null;
  }
}

/** Persist the agent state atomically with owner-only permissions. */
export function saveState(dataDir: string, state: AgentState): void {
  ensureDataDir(dataDir);
  const target = stateFilePath(dataDir);
  const temp = `${target}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(temp, target);
}

/** Remove the persisted agent state (used when the server rejects the token). */
export function clearState(dataDir: string): void {
  try {
    rmSync(stateFilePath(dataDir), { force: true });
  } catch {
    // Best effort.
  }
}
