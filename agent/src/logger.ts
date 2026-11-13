import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import winston from 'winston';
import Transport from 'winston-transport';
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
 * Winston transport that forwards structured entries to a mutable sink. It is
 * always attached; `setSink(null)` simply stops forwarding. A broken sink is
 * swallowed so it can never break logging or stall the transport stream.
 */
class ForwardTransport extends Transport {
  private sink: LogSink | null = null;

  setSink(sink: LogSink | null): void {
    this.sink = sink;
  }

  override log(info: unknown, callback: () => void): void {
    try {
      const sink = this.sink;
      if (sink !== null) {
        const entry = info as Record<string, unknown>;
        const level = entry.level as LogLevel;
        const message = String(entry.message ?? '');
        const timestamp = String(entry.timestamp ?? new Date().toISOString());
        sink({
          timestamp,
          level,
          message,
          context: entry.context,
          line: formatLogLine(timestamp, level, message, entry.context),
        });
      }
    } catch {
      // A broken sink must never break logging.
    } finally {
      callback();
    }
  }
}

/**
 * Winston-backed logger writing plain-text lines to the console and
 * `<dataDir>/logs/agent.log`, with a sink used to forward entries over the
 * agent WebSocket.
 */
export class AgentLogger {
  private readonly logger: winston.Logger;
  private readonly forward: ForwardTransport;
  private closed = false;

  constructor(options: AgentLoggerOptions) {
    const logDir = join(options.dataDir, 'logs');
    const logFile = join(logDir, 'agent.log');

    try {
      mkdirSync(logDir, { recursive: true, mode: 0o700 });
    } catch {
      // File transport retries; console and forwarding still work.
    }

    this.forward = new ForwardTransport();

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
    transports.push(this.forward);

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
      this.logger.add(new winston.transports.File({ filename: logFile, eol: '\n' }));
    } catch {
      // File logging is best effort.
    }
  }

  setSink(sink: LogSink | null): void {
    this.forward.setSink(sink);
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
    this.logger.log({ level, message, context });
  }
}

function formatLogLine(
  timestamp: string,
  level: LogLevel,
  message: string,
  context?: unknown,
): string {
  let line = `${timestamp} [${level.toUpperCase()}] ${message}`;
  if (context !== undefined) {
    line += ` ${stringifyContext(context)}`;
  }
  return line;
}

function stringifyContext(context: unknown): string {
  if (typeof context === 'string') return context;
  try {
    return JSON.stringify(context);
  } catch {
    return String(context);
  }
}
