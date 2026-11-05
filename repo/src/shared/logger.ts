export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

type LogMeta = object;

export class Logger {
  constructor(private level: LogLevel = 'info') {}

  private log(level: LogLevel, message: string, meta?: LogMeta): void {
    if (LEVELS[level] < LEVELS[this.level]) return;
    const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...meta });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  }

  debug(message: string, meta?: LogMeta): void {
    this.log('debug', message, meta);
  }

  info(message: string, meta?: LogMeta): void {
    this.log('info', message, meta);
  }

  warn(message: string, meta?: LogMeta): void {
    this.log('warn', message, meta);
  }

  error(message: string, meta?: LogMeta): void {
    this.log('error', message, meta);
  }
}

function levelFromEnv(): LogLevel {
  const value = (process.env.LOG_LEVEL ?? 'info').toLowerCase();
  return value === 'debug' || value === 'warn' || value === 'error' ? value : 'info';
}

export const logger = new Logger(levelFromEnv());
