import { describe, it, expect } from 'bun:test';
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
    nameAuto: false,
    gameId: 'game-1',
    agentId: null,
    sourceRepoId: null,
    sourceServerId: null,
    archive: null,
    archiveChecksum: null,
    executable: null,
    gamedigType: null,
    queryPort: null,
    serverPort: null,
    maxPlayers: null,
    serverConfig: null,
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
    name: 'Test Game',
    description: null,
    icon: null,
    logo: null,
    headerImage: null,
    imageCard: null,
    heroImage: null,
    type: 'FPS',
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

const gameScriptDefaults = {
  install: 'game-install',
  uninstall: 'game-uninstall',
  play: 'game-play',
  stop: 'game-stop',
  query: 'game-query',
  installBlockly: { source: 'game' },
  uninstallBlockly: { source: 'game' },
  playBlockly: { source: 'game' },
  stopBlockly: { source: 'game' },
  queryBlockly: { source: 'game' },
} as const;

describe('resolveScripts', () => {
  it('prefers the server override over the game default for every script field', () => {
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
    const game = makeGame(gameScriptDefaults);

    const resolved = resolveScripts(server, game);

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

  it('falls back to the game value when the server field is null', () => {
    const resolved = resolveScripts(makeServer(), makeGame(gameScriptDefaults));

    expect(resolved.install).toBe('game-install');
    expect(resolved.uninstall).toBe('game-uninstall');
    expect(resolved.play).toBe('game-play');
    expect(resolved.stop).toBe('game-stop');
    expect(resolved.query).toBe('game-query');
    expect(resolved.installBlockly).toEqual({ source: 'game' });
    expect(resolved.uninstallBlockly).toEqual({ source: 'game' });
    expect(resolved.playBlockly).toEqual({ source: 'game' });
    expect(resolved.stopBlockly).toEqual({ source: 'game' });
    expect(resolved.queryBlockly).toEqual({ source: 'game' });
  });

  it('returns null for every field when both server and game are unset', () => {
    expect(resolveScripts(makeServer(), undefined)).toEqual({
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

  it('returns null for every field when the game has no scripts either', () => {
    const resolved = resolveScripts(makeServer(), makeGame());

    expect(resolved.install).toBeNull();
    expect(resolved.uninstall).toBeNull();
    expect(resolved.play).toBeNull();
    expect(resolved.stop).toBeNull();
    expect(resolved.query).toBeNull();
    expect(resolved.installBlockly).toBeNull();
    expect(resolved.uninstallBlockly).toBeNull();
    expect(resolved.playBlockly).toBeNull();
    expect(resolved.stopBlockly).toBeNull();
    expect(resolved.queryBlockly).toBeNull();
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

  it('defaults the access URL to http://localhost:3000', () => {
    expect(env.AGENT_ACCESS_URL).toBe('http://localhost:3000');
    expect(archiveUrlForAgent('/uploads/servers/archives/abc.zip')).toBe(
      'http://localhost:3000/uploads/servers/archives/abc.zip',
    );
  });
});
