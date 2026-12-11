import { describe, it, expect } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { Game, Server } from '../../db/schema';
import { env } from '../../config';
import {
  agentBaseUrl,
  archiveUrlForAgent,
  resolveExecutable,
  resolveGamedigType,
  resolveQueryPort,
  resolveScripts,
} from './servers.service';

function makeServer(overrides: Partial<Server> = {}): Server {
  return {
    id: 1,
    name: 'Test Server',
    description: null,
    nameAuto: false,
    gameId: 'game-1',
    agentId: null,
    sourceRepoId: null,
    sourceServerId: null,
    sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
    archive: null,
    archiveChecksum: null,
    executable: null,
    steamAppId: null,
    gamedigType: null,
    queryPort: null,
    serverPort: null,
    maxPlayers: null,
    serverConfig: null,
    serverConfigFields: null,
    status: 'stopped',
    installStatus: 'idle',
    isInstalled: false,
    pid: null,
    currentPlayers: null,
    autoStart: false,
    install: null,
    uninstall: null,
    play: null,
    stop: null,
    query: null,
    installBlockly: null,
    uninstallBlockly: null,
    playBlockly: null,
    stopBlockly: null,
    queryBlockly: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: 'game-1',
    steamGridDbId: null,
    steamAppId: null,
    rawgId: null,
    igdbId: null,
    sourceRepoId: null,
    sourceGameId: null,
    sourceRepoGeneration: null, sourceRevision: null, sourceRevisionDigest: null,
    name: 'Test Game',
    description: null,
    icon: null,
    logo: null,
    headerImage: null,
    imageCard: null,
    heroImage: null,
    type: 'FPS',
    platform: 'archive',
    status: 'Draft',
    needsKey: false,
    executable: null,
    executables: null,
    archive: null,
    gamedigType: null,
    queryPort: null,
    install: null,
    uninstall: null,
    play: null,
    join: null,
    stop: null,
    query: null,
    installBlockly: null,
    uninstallBlockly: null,
    playBlockly: null,
    joinBlockly: null,
    prePlay: null,
    prePlayBlockly: null,
    stopBlockly: null,
    queryBlockly: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('resolveScripts', () => {
  it('preserves the dedicated server script and workspace for every operation', () => {
    const server = makeServer({
      install: 'server-install',
      uninstall: 'server-uninstall',
      play: 'server-play',
      stop: 'server-stop',
      query: 'server-query',
      installBlockly: { source: 'server' },
      uninstallBlockly: { source: 'server' },
      playBlockly: { source: 'server' },
      stopBlockly: { source: 'server' },
      queryBlockly: { source: 'server' },
    });
    const resolved = resolveScripts(server);

    expect(resolved.install).toBe('server-install');
    expect(resolved.uninstall).toBe('server-uninstall');
    expect(resolved.play).toBe('server-play');
    expect(resolved.stop).toBe('server-stop');
    expect(resolved.query).toBe('server-query');
    expect(resolved.installBlockly).toEqual({ source: 'server' });
    expect(resolved.uninstallBlockly).toEqual({ source: 'server' });
    expect(resolved.playBlockly).toEqual({ source: 'server' });
    expect(resolved.stopBlockly).toEqual({ source: 'server' });
    expect(resolved.queryBlockly).toEqual({ source: 'server' });
  });

  it('returns null for all ten unset server fields, permitting agent defaults', () => {
    expect(resolveScripts(makeServer())).toEqual({
      install: null,
      uninstall: null,
      play: null,
      stop: null,
      query: null,
      installBlockly: null,
      uninstallBlockly: null,
      playBlockly: null,
      stopBlockly: null,
      queryBlockly: null,
    });
  });

  it('preserves blank scripts rather than replacing them with another operation', () => {
    const blank = { install: '', uninstall: ' ', play: '\n', stop: '', query: '\t' };
    expect(resolveScripts(makeServer(blank))).toMatchObject(blank);
  });

  it('does not pair missing generated code with another script or workspace', () => {
    const server = makeServer({
      install: 'server-install', installBlockly: null,
      play: null, playBlockly: { blocks: { blocks: [{ type: 'start' }] } },
      query: 'server-query', queryBlockly: { source: 'server-query' },
    });
    expect(resolveScripts(server)).toEqual({
      install: 'server-install', installBlockly: null,
      uninstall: null, uninstallBlockly: null,
      play: null, playBlockly: server.playBlockly,
      stop: null, stopBlockly: null,
      query: 'server-query', queryBlockly: { source: 'server-query' },
    });
  });
});

describe('resolveGamedigType', () => {
  it('prefers the server gamedigType', () => {
    const server = makeServer({ gamedigType: 'valve' });
    const game = makeGame({ gamedigType: 'minecraft' });
    expect(resolveGamedigType(server, game)).toBe('valve');
  });

  it('falls back to the game gamedigType', () => {
    expect(resolveGamedigType(makeServer(), makeGame({ gamedigType: 'minecraft' }))).toBe(
      'minecraft',
    );
  });

  it('returns null when neither is set', () => {
    expect(resolveGamedigType(makeServer(), makeGame())).toBeNull();
    expect(resolveGamedigType(makeServer(), undefined)).toBeNull();
  });

  it('does not fall back to the game genre/type', () => {
    const game = makeGame({ type: 'FPS', gamedigType: null });
    expect(resolveGamedigType(makeServer(), game)).toBeNull();
  });
});

describe('resolveQueryPort', () => {
  it('prefers the server queryPort', () => {
    const server = makeServer({ queryPort: 27_015 });
    const game = makeGame({ queryPort: 25_565 });
    expect(resolveQueryPort(server, game)).toBe(27_015);
  });

  it('falls back to the game queryPort', () => {
    expect(resolveQueryPort(makeServer(), makeGame({ queryPort: 25_565 }))).toBe(25_565);
  });

  it('returns null when neither is set', () => {
    expect(resolveQueryPort(makeServer(), makeGame())).toBeNull();
  });
});

describe('resolveExecutable', () => {
  it('prefers the server executable', () => {
    const server = makeServer({ executable: 'server.exe' });
    const game = makeGame({ executable: 'game.exe' });
    expect(resolveExecutable(server, game)).toBe('server.exe');
  });

  it('falls back to the game executable', () => {
    expect(resolveExecutable(makeServer(), makeGame({ executable: 'game.exe' }))).toBe('game.exe');
  });

  it('returns null when neither is set', () => {
    expect(resolveExecutable(makeServer(), makeGame())).toBeNull();
  });
});

describe('agentBaseUrl', () => {
  it('uses the agent apiPort when set', () => {
    expect(agentBaseUrl({ ip: '192.168.1.10', apiPort: 4000 })).toBe('http://192.168.1.10:4000');
  });

  it('falls back to env.AGENT_API_PORT when apiPort is null', () => {
    expect(agentBaseUrl({ ip: '10.0.0.5', apiPort: null })).toBe(
      `http://10.0.0.5:${env.AGENT_API_PORT}`,
    );
  });

  it('defaults the fallback port to 3001', () => {
    expect(env.AGENT_API_PORT).toBe(3001);
    expect(agentBaseUrl({ ip: '10.0.0.5', apiPort: null })).toBe('http://10.0.0.5:3001');
  });

  it('produces the http://<ip>:<port> shape', () => {
    expect(agentBaseUrl({ ip: '10.0.0.5', apiPort: 4000 })).toMatch(/^http:\/\/10\.0\.0\.5:4000$/);
  });
});

describe('archiveUrlForAgent', () => {
  it('prefixes the stored archive path with env.AGENT_ACCESS_URL', () => {
    expect(archiveUrlForAgent('/uploads/servers/archives/abc.zip')).toBe(
      `${env.AGENT_ACCESS_URL}/uploads/servers/archives/abc.zip`,
    );
  });

  it('defaults the HTTP port and archive origin when no settings are supplied', () => {
    const childEnv = { ...process.env };
    delete childEnv.PORT;
    delete childEnv.AGENT_ACCESS_URL;
    const child = Bun.spawnSync([
      process.execPath, '--no-env-file', '-e',
      'import { env } from "@/config"; console.log(JSON.stringify([env.PORT, env.AGENT_ACCESS_URL]));',
    ], { env: childEnv, cwd: fileURLToPath(new URL('../../../', import.meta.url)) });
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(child.stdout.toString())).toEqual([3000, 'http://localhost:3000']);
  });
});
