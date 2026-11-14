import { mkdirSync } from 'node:fs';
import { protectDataDirectory } from './core/platform';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import winston from 'winston';
import type Transport from 'winston-transport';
import type { LogLevel } from './config';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  context?: unknown;
  /** Fully formatted plain-text line, including the timestamp and level. */
  line: string;
}

export type LogSink = (entry: LogEntry) => void;

interface AgentLoggerOptions {
  dataDir: string;
  level?: LogLevel;
  /** Set to false to suppress console output (used by tests). Defaults to true. */
  console?: boolean;
}

/** Upper bound for flushing transports during shutdown. */
const CLOSE_TIMEOUT_MS = 2_000;

/**
 * Winston-backed logger writing plain-text lines to the console and
 * `<dataDir>/logs/agent.log`, with a sink used to forward entries over the
 * agent WebSocket.
 */
export class AgentLogger {
  private readonly logger: winston.Logger;
  private closed = false;
  private sink: LogSink | null = null;

  constructor(options: AgentLoggerOptions) {
    protectDataDirectory(options.dataDir);
    const logDir = join(options.dataDir, 'logs');
    const logFile = join(logDir, 'agent.log');

    try {
      mkdirSync(logDir, { recursive: true, mode: 0o700 });
    } catch {
      // File transport retries; console and forwarding still work.
    }

    const transports: Transport[] = [];
    if (options.console !== false) {
      transports.push(
        new winston.transports.Console({
          forceConsole: true,
          stderrLevels: ['error'],
          consoleWarnLevels: ['warn'],
        }),
      );
    }
    // Forward synchronously in write(), independently of the local log level.

    this.logger = winston.createLogger({
      level: options.level ?? 'info',
      exitOnError: false,
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf((info) =>
          formatLogLine(
            String(info.timestamp),
            info.level as LogLevel,
            String(info.message),
            info.context,
          ),
        ),
      ),
      transports,
    });

    // A failing transport must never crash the agent.
    this.logger.on('error', () => {});
    this.logger.on('warn', () => {});

    try {
      this.logger.add(new winston.transports.File({ filename: logFile, eol: '\n',
        maxsize: 5 * 1024 * 1024, maxFiles: 3, tailable: true }));
    } catch {
      // File logging is best effort.
    }
  }

  setSink(sink: LogSink | null): void {
    this.sink = sink;
  }

  debug(message: string, context?: unknown): void {
    this.write('debug', message, context);
  }

  info(message: string, context?: unknown): void {
    this.write('info', message, context);
  }

  warn(message: string, context?: unknown): void {
    this.write('warn', message, context);
  }

  error(message: string, context?: unknown): void {
    this.write('error', message, context);
  }

  /**
   * Flush and close every transport. Safe to call more than once.
   */
  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };

      this.logger.once('finish', finish);
      const timer = setTimeout(finish, CLOSE_TIMEOUT_MS);
      if (typeof timer.unref === 'function') timer.unref();

      try {
        this.logger.end();
      } catch {
        finish();
      }
    });
  }

  private write(level: LogLevel, message: string, context?: unknown): void {
    if (this.closed) return;
    message = sanitizeTerminalText(message);
    // Keep the trusted job/stream label on every line of worker output. Runtime
    // chunks may contain newlines; do not let them become unlabeled log entries.
    const workerPrefix = message.match(/^\[server=\d+ job=[0-9a-f-]+ op=(?:install|uninstall|start|stop)\] (?:stdout|stderr): /i)?.[0];
    if (workerPrefix) message = message.split('\n').join(`\n${workerPrefix}`);
    const timestamp = new Date().toISOString();
    const safeContext = context === undefined ? undefined : stringifyContext(context);
    try {
      this.sink?.({ timestamp, level, message, context: safeContext,
        line: formatLogLine(timestamp, level, message, safeContext) });
    } catch { /* A broken sink must not break local logging. */ }
    this.logger.log({ level, message, context: safeContext, timestamp });
  }
}

function formatLogLine(
  timestamp: string,
  level: LogLevel,
  message: string,
  context?: unknown,
): string {
  let line = message;
  if (context !== undefined) {
    // write() has already sanitized and bounded this context. Do not sanitize
    // its serialized string again, which would halve longer Error stacks.
    line += ` ${typeof context === 'string' ? context : stringifyContext(context)}`;
  }
  const prefix = `${timestamp} [${level.toUpperCase()}] `;
  return line.split('\n').map(part => prefix + part).join('\n');
}

/** Strip ANSI/OSC sequences and C0/C1 controls, retaining only newline and tab.
 * This is terminal safety, not redaction of secrets printed by trusted scripts.
 */
function sanitizeTerminalText(text: string): string {
  // Keep line/tab boundaries out of the escape parser: malformed CSI sequences
  // must not consume a following newline or tab while looking for a terminator.
  return text.split(/([\n\t])/).map(part => part === '\n' || part === '\t' ? part
    : stripVTControlCharacters(part).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')).join('');
}

function stringifyContext(context: unknown): string {
  const seen = new WeakSet<object>();
  const sanitize = (value: unknown, depth: number): unknown => {
    if (depth > 5) return '[depth limited]';
    if (typeof value === 'string') return sanitizeTerminalText(value).slice(0, 4000);
    if (typeof value === 'bigint') return String(value);
    if (typeof value !== 'object' || value === null) return value;
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    if (value instanceof Error) return { name: sanitizeTerminalText(value.name), message: sanitizeTerminalText(value.message),
      stack: value.stack === undefined ? undefined : sanitizeTerminalText(value.stack).slice(0, 6000) };
    if (Array.isArray(value)) return value.slice(0, 30).map(item => sanitize(item, depth + 1));
    return Object.fromEntries(Object.entries(value).slice(0, 30).map(([key, item]) => [sanitizeTerminalText(key),
      /token|password|secret|authorization|cookie|credential|^env$|^payload$|^body$/i.test(key)
        ? '[redacted]' : sanitize(item, depth + 1)]));
  };
  try {
    const value = sanitize(context, 0);
    return (typeof value === 'string' ? value : JSON.stringify(value) ?? '[undefined]').slice(0, 8000);
  } catch {
    return '[unserializable context]';
  }
}
