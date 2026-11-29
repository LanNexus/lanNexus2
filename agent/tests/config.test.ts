import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  detectLanIp,
  loadState,
  parseArgs,
  resolveConfig,
  CONFIG_HELP,
  saveState,
  serverBaseUrl,
  wsUrlFromBase,
  type AgentState,
} from '../src/config';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('serverBaseUrl', () => {
  it('uses the standard HTTP port for a bare IP', () => {
    expect(serverBaseUrl('192.168.1.10')).toBe('http://192.168.1.10');
  });

  it('uses port 80 for HTTP with or without an explicit standard port', () => {
    expect(serverBaseUrl('http://example.com')).toBe('http://example.com');
    expect(serverBaseUrl('http://example.com:80')).toBe('http://example.com');
  });

  it('leaves an https URL without a port alone', () => {
    expect(serverBaseUrl('https://example.com')).toBe('https://example.com');
  });

  it('preserves an explicit port', () => {
    expect(serverBaseUrl('http://example.com:8080')).toBe('http://example.com:8080');
    expect(serverBaseUrl('https://example.com:8443')).toBe('https://example.com:8443');
  });

  it('strips trailing slashes before normalizing', () => {
    expect(serverBaseUrl('http://example.com/')).toBe('http://example.com');
    expect(serverBaseUrl('http://example.com:8080/')).toBe('http://example.com:8080');
  });

  it('keeps a URL path with the default port', () => {
    expect(serverBaseUrl('http://example.com/lannexus')).toBe('http://example.com/lannexus');
  });
});

describe('parseArgs', () => {
  it('parses --key value pairs', () => {
    const args = parseArgs(['--server', 'http://localhost:3000', '--name', 'Living Room']);
    expect(args.get('server')).toBe('http://localhost:3000');
    expect(args.get('name')).toBe('Living Room');
  });

  it('parses --key=value pairs', () => {
    const args = parseArgs(['--server=http://localhost:3000', '--port=4000']);
    expect(args.get('server')).toBe('http://localhost:3000');
    expect(args.get('port')).toBe('4000');
  });

  it('stores an empty string when a value is missing', () => {
    const args = parseArgs(['--server']);
    expect(args.get('server')).toBe('');
  });

  it('does not consume a following flag as a value', () => {
    const args = parseArgs(['--server', '--name', 'Agent']);
    expect(args.get('server')).toBe('');
    expect(args.get('name')).toBe('Agent');
  });

  it('ignores arguments without a leading --', () => {
    const args = parseArgs(['positional', '--server', 'http://localhost:3000']);
    expect(args.has('positional')).toBe(false);
    expect(args.get('server')).toBe('http://localhost:3000');
  });
});

describe('execution transport config', () => {
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.AGENT_ALLOW_INSECURE_EXECUTION;
    delete process.env.AGENT_ALLOW_INSECURE_EXECUTION;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.AGENT_ALLOW_INSECURE_EXECUTION;
    else process.env.AGENT_ALLOW_INSECURE_EXECUTION = previous;
  });

  const config = (...flags: string[]) => resolveConfig(['--server', 'http://localhost:3000', ...flags]);

  it('defaults the insecure opt-in to false for both transports', () => {
    expect(config().allowInsecureExecution).toBe(false);
    expect(resolveConfig(['--server', 'https://controller.example']).allowInsecureExecution).toBe(false);
  });

  it('accepts bare, equals, and separated CLI boolean flags', () => {
    expect(config('--allow-insecure-execution').allowInsecureExecution).toBe(true);
    expect(config('--allow-insecure-execution=true').allowInsecureExecution).toBe(true);
    expect(config('--allow-insecure-execution', 'false').allowInsecureExecution).toBe(false);
    expect(config('--allow-insecure-execution', '--name', 'Agent').allowInsecureExecution).toBe(true);
  });

  it('reads explicit environment true and false', () => {
    process.env.AGENT_ALLOW_INSECURE_EXECUTION = 'true';
    expect(config().allowInsecureExecution).toBe(true);
    process.env.AGENT_ALLOW_INSECURE_EXECUTION = 'false';
    expect(config().allowInsecureExecution).toBe(false);
    process.env.AGENT_ALLOW_INSECURE_EXECUTION = '';
    expect(config().allowInsecureExecution).toBe(false);
  });

  it('gives CLI precedence over environment values', () => {
    process.env.AGENT_ALLOW_INSECURE_EXECUTION = 'true';
    expect(config('--allow-insecure-execution=false').allowInsecureExecution).toBe(false);
    process.env.AGENT_ALLOW_INSECURE_EXECUTION = 'false';
    expect(config('--allow-insecure-execution').allowInsecureExecution).toBe(true);
  });

  it('rejects unrecognized booleans rather than enabling execution', () => {
    expect(() => config('--allow-insecure-execution=perhaps')).toThrow('expected true or false');
    process.env.AGENT_ALLOW_INSECURE_EXECUTION = '1';
    expect(() => config()).toThrow('expected true or false');
  });

  it('exposes transport security help without requiring a server', () => {
    expect(() => resolveConfig(['--help'])).toThrow(CONFIG_HELP);
    expect(CONFIG_HELP).toContain('HTTPS permits execution by default');
    expect(CONFIG_HELP).toContain('HTTP API never executes');
  });
});

describe('SteamCMD config', () => {
  it('uses an absolute CLI or environment path, with CLI precedence', () => {
    const previous = process.env.AGENT_STEAMCMD_PATH;
    const environmentPath = join(tmpdir(), 'steamcmd-env');
    const cliPath = join(tmpdir(), 'steamcmd cli');
    try {
      delete process.env.AGENT_STEAMCMD_PATH;
      expect(resolveConfig(['--server', 'localhost']).steamcmdPath).toBeUndefined();
      process.env.AGENT_STEAMCMD_PATH = environmentPath;
      expect(resolveConfig(['--server', 'localhost']).steamcmdPath).toBe(environmentPath);
      expect(resolveConfig(['--server', 'localhost', '--steamcmd-path', cliPath]).steamcmdPath).toBe(cliPath);
      expect(() => resolveConfig(['--server', 'localhost', '--steamcmd-path'])).toThrow('absolute executable path');
      expect(() => resolveConfig(['--server', 'localhost', '--steamcmd-path', 'relative/steamcmd'])).toThrow('absolute executable path');
      process.env.AGENT_STEAMCMD_PATH = 'relative/steamcmd';
      expect(() => resolveConfig(['--server', 'localhost'])).toThrow('absolute executable path');
    } finally {
      if (previous === undefined) delete process.env.AGENT_STEAMCMD_PATH;
      else process.env.AGENT_STEAMCMD_PATH = previous;
    }
  });
});

describe('loadState/saveState', () => {
  it('round-trips the persisted state', () => {
    const dir = makeTempDir('agent-config-');
    const state: AgentState = {
      serverUrl: 'http://localhost:3000',
      token: 'raw-token',
      agentId: 7,
      name: 'Living Room PC',
    };

    saveState(dir, state);
    expect(loadState(dir)).toEqual(state);
  });

  it('leaves no temporary file behind after saving', () => {
    const dir = makeTempDir('agent-config-');
    saveState(dir, { serverUrl: 'http://localhost:3000', token: null, agentId: null, name: 'Agent' });

    expect(readdirSync(dir)).not.toContain('agent.json.tmp');
    expect(readdirSync(dir)).toContain('agent.json');
  });

  it('returns null when the state file is missing', () => {
    const dir = makeTempDir('agent-config-');
    expect(loadState(dir)).toBeNull();
  });

  it('returns null when the state file contains invalid JSON', () => {
    const dir = makeTempDir('agent-config-');
    writeFileSync(join(dir, 'agent.json'), '{ not valid json', 'utf8');
    expect(loadState(dir)).toBeNull();
  });
});

it('uses discovery only without an explicit or saved controller', () => {
  const previousServer = process.env.AGENT_SERVER;
  const previousToken = process.env.AGENT_TOKEN;
  delete process.env.AGENT_SERVER;
  delete process.env.AGENT_TOKEN;
  try {
    const dir = makeTempDir('agent-discovery-config-');
    const flags = ['--data-dir', dir];
    expect(resolveConfig(flags)).toMatchObject({ server: null, serverSource: 'discovery' });
    expect(() => resolveConfig([...flags, '--token', 'existing-token'])).toThrow('without a saved controller');

    const serverUrl = 'http://192.168.1.10:80';
    saveState(dir, { serverUrl, token: 'saved-token', agentId: 1, name: 'Agent' });
    expect(resolveConfig(flags)).toMatchObject({ server: serverUrl, serverSource: 'saved' });
    expect(resolveConfig([...flags, '--server', '192.168.1.10']))
      .toMatchObject({ server: serverUrl, serverSource: 'configured' });

    process.env.AGENT_SERVER = 'https://controller.example';
    expect(resolveConfig(flags)).toMatchObject({ server: 'https://controller.example', serverSource: 'configured' });
    expect(resolveConfig([...flags, '--server', '127.0.0.1']))
      .toMatchObject({ server: 'http://127.0.0.1', serverSource: 'configured' });
  } finally {
    if (previousServer === undefined) delete process.env.AGENT_SERVER;
    else process.env.AGENT_SERVER = previousServer;
    if (previousToken === undefined) delete process.env.AGENT_TOKEN;
    else process.env.AGENT_TOKEN = previousToken;
  }
});

describe('detectLanIp', () => {
  it('returns a non-empty string', () => {
    const ip = detectLanIp();
    expect(typeof ip).toBe('string');
    expect(ip.length).toBeGreaterThan(0);
  });
});

describe('wsUrlFromBase', () => {
  it('derives a ws URL from an http base', () => {
    expect(wsUrlFromBase('http://localhost:3000')).toBe('ws://localhost:3000/ws/agent');
  });

  it('derives a wss URL from an https base', () => {
    expect(wsUrlFromBase('https://example.com')).toBe('wss://example.com/ws/agent');
  });

  it('replaces any path, query, and hash', () => {
    expect(wsUrlFromBase('http://localhost:3000/some/path?x=1#frag')).toBe(
      'ws://localhost:3000/ws/agent',
    );
  });
});
