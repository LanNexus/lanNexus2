import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  detectLanIp,
  loadState,
  parseArgs,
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
  it('adds http and port 3000 to a bare IP', () => {
    expect(serverBaseUrl('192.168.1.10')).toBe('http://192.168.1.10:3000');
  });

  it('adds port 3000 to an http URL without a port', () => {
    expect(serverBaseUrl('http://example.com')).toBe('http://example.com:3000');
  });

  it('leaves an https URL without a port alone', () => {
    expect(serverBaseUrl('https://example.com')).toBe('https://example.com');
  });

  it('preserves an explicit port', () => {
    expect(serverBaseUrl('http://example.com:8080')).toBe('http://example.com:8080');
    expect(serverBaseUrl('https://example.com:8443')).toBe('https://example.com:8443');
  });

  it('strips trailing slashes before normalizing', () => {
    expect(serverBaseUrl('http://example.com/')).toBe('http://example.com:3000');
    expect(serverBaseUrl('http://example.com:8080/')).toBe('http://example.com:8080');
  });

  it('appends the default port to the host of a URL that carries a path', () => {
    expect(serverBaseUrl('http://example.com/lannexus')).toBe('http://example.com:3000/lannexus');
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
