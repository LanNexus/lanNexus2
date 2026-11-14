import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentLogger, type LogEntry } from '../src/logger';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for log delivery');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function makeCollector() {
  const entries: LogEntry[] = [];
  return {
    entries,
    sink: (entry: LogEntry): void => {
      entries.push(entry);
    },
  };
}

describe('AgentLogger', () => {
  it('strips terminal controls from message/context before forwarding and file output', async () => {
    const dir = makeTempDir('agent-logger-terminal-');
    const logger = new AgentLogger({ dataDir: dir, console: false });
    const collector = makeCollector();
    logger.setSink(collector.sink);
    const controls = '\u001b[31mred\u001b[0m\u001b]0;evil title\u0007\u001b]8;;https://untrusted.invalid\u001b\\link\u001b]8;;\u001b\\\u0000\r\u009b';
    logger.info(`safe ${controls}\nnext\tcolumn`, { detail: controls, error: new Error(controls) });
    const entry = collector.entries[0]!;
    expect(entry.message).toBe('safe redlink\nnext\tcolumn');
    expect(entry.line).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    expect(entry.line).not.toContain('evil title');
    expect(entry.line).not.toContain('untrusted.invalid');
    expect(entry.line).not.toContain('\\u001b');
    expect(entry.line.split('\n')[1]).toStartWith(`${entry.timestamp} [INFO] next\tcolumn`);
    await logger.close();
    const content = readFileSync(join(dir, 'logs', 'agent.log'), 'utf8');
    expect(content).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    expect(content).toContain('safe redlink');
  });

  it('keeps worker identity and stream prefixes on every multiline output line', async () => {
    const logger = new AgentLogger({ dataDir: makeTempDir('agent-logger-worker-prefix-'), console: false });
    const collector = makeCollector();
    logger.setSink(collector.sink);
    const prefix = '[server=42 job=12345678-1234-1234-1234-123456789abc op=start] stdout: ';
    logger.info(`${prefix}first\n\u001b[2Jsecond\nthird`);
    const entry = collector.entries[0]!;
    expect(entry.message.split('\n')).toEqual([`${prefix}first`, `${prefix}second`, `${prefix}third`]);
    for (const line of entry.line.split('\n')) expect(line).toStartWith(`${entry.timestamp} [INFO] ${prefix}`);
    await logger.close();
  });

  it('forwards every entry field to the sink', async () => {
    const dir = makeTempDir('agent-logger-sink-');
    const logger = new AgentLogger({ dataDir: dir, level: 'debug', console: false });
    const collector = makeCollector();
    logger.setSink(collector.sink);

    logger.info('hello', { a: 1 });
    await waitFor(() => collector.entries.length === 1);

    const entry = collector.entries[0]!;
    expect(entry.level).toBe('info');
    expect(entry.message).toBe('hello');
    expect(entry.context).toEqual('{"a":1}');
    expect(Number.isNaN(Date.parse(entry.timestamp))).toBe(false);
    expect(entry.line).toContain('[INFO] hello');
    expect(entry.line).toContain('"a":1');

    await logger.close();
  });

  it('forwards debug independently of the configured local level', async () => {
    const dir = makeTempDir('agent-logger-level-');
    const logger = new AgentLogger({ dataDir: dir, level: 'warn', console: false });
    const collector = makeCollector();
    logger.setSink(collector.sink);

    logger.debug('remote debug');
    logger.warn('kept');
    await waitFor(() => collector.entries.length === 2);

    expect(collector.entries[0]!.level).toBe('debug');
    expect(collector.entries[1]!.message).toBe('kept');

    await logger.close();
    const content = readFileSync(join(dir, 'logs', 'agent.log'), 'utf8');
    expect(content).not.toContain('remote debug');
    expect(content).toContain('kept');
  });

  it('preserves Error stacks and bounds/redacts nested context safely', async () => {
    const logger = new AgentLogger({ dataDir: makeTempDir('agent-logger-safe-'), console: false });
    const collector = makeCollector();
    logger.setSink(collector.sink);
    const context: Record<string, unknown> = { error: new Error('failure'), token: 'do-not-log', env: { SECRET: 'hidden' } };
    context.self = context;
    logger.error('failed', context);
    expect(collector.entries[0]!.line).toContain('Error: failure');
    expect(collector.entries[0]!.line).toContain('[circular]');
    expect(collector.entries[0]!.line).not.toContain('do-not-log');
    expect(collector.entries[0]!.line).not.toContain('hidden');
    await logger.close();
  });

  it('does not truncate already sanitized Error stacks a second time', async () => {
    const dir = makeTempDir('agent-logger-long-stack-');
    const logger = new AgentLogger({ dataDir: dir, console: false });
    const collector = makeCollector();
    logger.setSink(collector.sink);
    const error = new Error('long stack');
    error.stack = `Error: long stack\n${'x'.repeat(5000)}\nSTACK_TAIL`;
    logger.error('failed', error);
    expect(collector.entries[0]!.line).toContain('STACK_TAIL');
    await logger.close();
    expect(readFileSync(join(dir, 'logs', 'agent.log'), 'utf8')).toContain('STACK_TAIL');
  });

  it('stringifies context in the log line', async () => {
    const dir = makeTempDir('agent-logger-context-');
    const logger = new AgentLogger({ dataDir: dir, level: 'debug', console: false });
    const collector = makeCollector();
    logger.setSink(collector.sink);

    logger.info('object', { a: 1 });
    logger.info('string', 'plain');
    logger.info('missing');
    logger.info('null', null);
    await waitFor(() => collector.entries.length === 4);

    const lines = collector.entries.map((entry) => entry.line);
    expect(lines[0]).toContain('[INFO] object {"a":1}');
    expect(lines[1]).toContain('[INFO] string plain');
    expect(lines[2]).toBe(`${collector.entries[2]!.timestamp} [INFO] missing`);
    expect(lines[3]).toContain('[INFO] null null');

    await logger.close();
  });

  it('swallows sink errors and keeps logging', async () => {
    const dir = makeTempDir('agent-logger-sink-error-');
    const logger = new AgentLogger({ dataDir: dir, level: 'info', console: false });
    logger.setSink(() => {
      throw new Error('sink failed');
    });

    expect(() => logger.info('still logged')).not.toThrow();
    await logger.close();

    const content = readFileSync(join(dir, 'logs', 'agent.log'), 'utf8');
    expect(content).toContain('[INFO] still logged');
  });

  it('stops forwarding after setSink(null)', async () => {
    const dir = makeTempDir('agent-logger-sink-off-');
    const logger = new AgentLogger({ dataDir: dir, level: 'info', console: false });
    const collector = makeCollector();
    logger.setSink(collector.sink);

    logger.info('forwarded');
    await waitFor(() => collector.entries.length === 1);

    logger.setSink(null);
    logger.info('not forwarded');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(collector.entries.length).toBe(1);
    await logger.close();
  });

  it('flushes plain-text lines to the log file on close', async () => {
    const dir = makeTempDir('agent-logger-file-');
    const logger = new AgentLogger({ dataDir: dir, level: 'info', console: false });

    logger.info('to file');
    await logger.close();

    const content = readFileSync(join(dir, 'logs', 'agent.log'), 'utf8');
    expect(content).toContain('[INFO] to file');
  });

  it('routes console output to the matching console method', async () => {
    const dir = makeTempDir('agent-logger-console-');
    const originalLog = console.log;
    const originalWarn = console.warn;
    const originalError = console.error;
    const logLines: string[] = [];
    const warnLines: string[] = [];
    const errorLines: string[] = [];
    console.log = (...args: unknown[]) => {
      logLines.push(args.join(' '));
    };
    console.warn = (...args: unknown[]) => {
      warnLines.push(args.join(' '));
    };
    console.error = (...args: unknown[]) => {
      errorLines.push(args.join(' '));
    };

    const logger = new AgentLogger({ dataDir: dir, level: 'debug', console: true });
    try {
      logger.info('info line');
      logger.warn('warn line');
      logger.error('error line');
      await waitFor(() => errorLines.some((line) => line.includes('[ERROR] error line')));

      expect(logLines.some((line) => line.includes('[INFO] info line'))).toBe(true);
      expect(warnLines.some((line) => line.includes('[WARN] warn line'))).toBe(true);
      expect(errorLines.some((line) => line.includes('[ERROR] error line'))).toBe(true);
    } finally {
      console.log = originalLog;
      console.warn = originalWarn;
      console.error = originalError;
      await logger.close();
    }
  });
});
