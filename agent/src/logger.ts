import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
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
}

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/**
 * Plain-text logger writing to the console and `<dataDir>/logs/agent.log`, with
 * an optional sink used to forward entries over the agent WebSocket.
 */
export class AgentLogger {
  private readonly logDir: string;
  private readonly logFile: string;
  private readonly level: LogLevel;
  private sink: LogSink | null = null;

  constructor(options: AgentLoggerOptions) {
    this.level = options.level ?? 'info';
    this.logDir = join(options.dataDir, 'logs');
    this.logFile = join(this.logDir, 'agent.log');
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

  private write(level: LogLevel, message: string, context?: unknown): void {
    if (LEVEL_RANK[level] < LEVEL_RANK[this.level]) return;

    const timestamp = new Date().toISOString();
    let line = `${timestamp} [${level.toUpperCase()}] ${message}`;
    if (context !== undefined) {
      line += ` ${stringifyContext(context)}`;
    }

    this.print(line, level);
    this.append(line);

    if (this.sink !== null) {
      try {
        this.sink({ timestamp, level, message, context, line });
      } catch {
        // A broken sink must never break logging.
      }
    }
  }

  private print(line: string, level: LogLevel): void {
    switch (level) {
      case 'debug':
        console.debug(line);
        break;
      case 'info':
        console.info(line);
        break;
      case 'warn':
        console.warn(line);
        break;
      case 'error':
        console.error(line);
        break;
    }
  }

  private append(line: string): void {
    try {
      mkdirSync(this.logDir, { recursive: true, mode: 0o700 });
      appendFileSync(this.logFile, `${line}\n`, 'utf8');
    } catch {
      // File logging is best effort.
    }
  }
}

function stringifyContext(context: unknown): string {
  if (typeof context === 'string') return context;
  try {
    return JSON.stringify(context);
  } catch {
    return String(context);
  }
}
