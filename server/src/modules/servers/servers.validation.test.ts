import { describe, it, expect } from 'bun:test';
import type { ServerConfigField } from './servers.config';
import {
  createServerSchema,
  updateServerSchema,
  listServersSchema,
  installStatusSchema,
  runStatusSchema,
  heartbeatSchema,
  serverStatusQuerySchema,
  SERVER_STATUSES,
  SERVER_INSTALL_STATUSES,
} from './servers.validation';

const minimalServer = { name: 'Test Server', gameId: 'game-1' };

describe('dedicated server Steam app ID', () => {
  it('accepts valid strings and null, and preserves omission', () => {
    for (const steamAppId of ['1', '1234567890', null]) {
      expect(createServerSchema.parse({ ...minimalServer, steamAppId }).steamAppId).toBe(steamAppId);
      expect(updateServerSchema.parse({ steamAppId }).steamAppId).toBe(steamAppId);
    }
    expect(Object.hasOwn(createServerSchema.parse(minimalServer), 'steamAppId')).toBe(false);
    expect(Object.hasOwn(updateServerSchema.parse({ name: 'Updated' }), 'steamAppId')).toBe(false);
  });

  it('rejects invalid IDs without coercion', () => {
    for (const steamAppId of ['', '0', '01', '12345678901', '-1', '+1', ' 1', '1\n', '1.0', 'a', 1]) {
      expect(createServerSchema.safeParse({ ...minimalServer, steamAppId }).success).toBe(false);
      expect(updateServerSchema.safeParse({ steamAppId }).success).toBe(false);
    }
  });
});

describe('server configuration payloads', () => {
  it('accepts definitions-only changes without inventing or clearing runtime values', () => {
    const definitions: (ServerConfigField[] | null)[] = [null, [], [{ key: 'port', type: 'number' }]];
    for (const serverConfigFields of definitions) {
      const result = updateServerSchema.parse({ serverConfigFields });
      expect(result.serverConfigFields).toEqual(serverConfigFields);
      expect(Object.hasOwn(result, 'serverConfig')).toBe(false);
      const created = createServerSchema.parse({ ...minimalServer, serverConfigFields });
      expect(created.serverConfigFields).toEqual(serverConfigFields);
      expect(Object.hasOwn(created, 'serverConfig')).toBe(false);
    }
  });

  it('retains exact prototype-like runtime keys through request validation', () => {
    const serverConfig = JSON.parse('{"__proto__":null,"constructor":false,"toString":0,"empty":""}');
    const parsed = updateServerSchema.parse({ serverConfig });
    expect(parsed.serverConfig).toEqual(serverConfig);
    expect(Object.hasOwn(parsed.serverConfig!, '__proto__')).toBe(true);
  });

  it('rejects invalid definitions and non-JSON runtime values for both create and update', () => {
    for (const input of [
      { serverConfigFields: [{ key: '', type: 'text' }] },
      { serverConfigFields: [{ key: 'a', type: 'text' }, { key: 'a', type: 'json' }] },
      { serverConfigFields: [{ key: 'a', type: 'invalid' }] },
      { serverConfig: { nested: [Infinity] } },
      { serverConfig: { missing: undefined } },
    ]) {
      expect(createServerSchema.safeParse({ ...minimalServer, ...input }).success).toBe(false);
      expect(updateServerSchema.safeParse(input).success).toBe(false);
    }
  });
});

describe('createServerSchema', () => {
  it('accepts a minimal payload with only name and gameId', () => {
    const result = createServerSchema.safeParse(minimalServer);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.name).toBe('Test Server');
      expect(result.data.gameId).toBe('game-1');
    }
  });

  it('leaves optional status fields undefined when omitted', () => {
    const result = createServerSchema.safeParse(minimalServer);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.status).toBeUndefined();
      expect(result.data.installStatus).toBeUndefined();
      expect(result.data.isInstalled).toBeUndefined();
      expect(result.data.autoStart).toBeUndefined();
    }
  });

  it('accepts a payload without a name (derived from the game)', () => {
    expect(createServerSchema.safeParse({ gameId: 'game-1' }).success).toBe(true);
  });

  it('rejects a payload without gameId', () => {
    expect(createServerSchema.safeParse({ name: 'Test Server' }).success).toBe(false);
  });

  it('accepts an empty name (derived from the game)', () => {
    expect(createServerSchema.safeParse({ name: '', gameId: 'game-1' }).success).toBe(true);
  });

  it('rejects a name longer than 255 characters', () => {
    expect(
      createServerSchema.safeParse({ name: 'a'.repeat(256), gameId: 'game-1' }).success,
    ).toBe(false);
  });

  it('coerces agentId, queryPort, serverPort, maxPlayers, and pid from numeric strings', () => {
    const result = createServerSchema.safeParse({
      ...minimalServer,
      agentId: '3',
      queryPort: '27015',
      serverPort: '27016',
      maxPlayers: '16',
      pid: '4321',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.agentId).toBe(3);
      expect(result.data.queryPort).toBe(27015);
      expect(result.data.serverPort).toBe(27016);
      expect(result.data.maxPlayers).toBe(16);
      expect(result.data.pid).toBe(4321);
    }
  });

  it('allows agentId and pid to be null', () => {
    const result = createServerSchema.safeParse({
      ...minimalServer,
      agentId: null,
      pid: null,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.agentId).toBeNull();
      expect(result.data.pid).toBeNull();
    }
  });

  describe('port and player bounds', () => {
    it('rejects queryPort outside 1-65535', () => {
      for (const queryPort of [0, -1, 65_536, 1.5]) {
        expect(createServerSchema.safeParse({ ...minimalServer, queryPort }).success).toBe(false);
      }
    });

    it('rejects serverPort outside 1-65535', () => {
      for (const serverPort of [0, -1, 65_536, 1.5]) {
        expect(createServerSchema.safeParse({ ...minimalServer, serverPort }).success).toBe(false);
      }
    });

    it('accepts ports at the boundaries', () => {
      const result = createServerSchema.safeParse({
        ...minimalServer,
        queryPort: 1,
        serverPort: 65_535,
      });
      expect(result.success).toBe(true);
    });

    it('rejects maxPlayers below 1', () => {
      for (const maxPlayers of [0, -5]) {
        expect(createServerSchema.safeParse({ ...minimalServer, maxPlayers }).success).toBe(false);
      }
    });

    it('rejects negative currentPlayers', () => {
      expect(createServerSchema.safeParse({ ...minimalServer, currentPlayers: -1 }).success).toBe(
        false,
      );
      expect(
        createServerSchema.safeParse({ ...minimalServer, currentPlayers: '-1' }).success,
      ).toBe(false);
    });

    it('rejects non-positive agentId and pid', () => {
      for (const agentId of [0, -1]) {
        expect(createServerSchema.safeParse({ ...minimalServer, agentId }).success).toBe(false);
      }
      for (const pid of [0, -1]) {
        expect(createServerSchema.safeParse({ ...minimalServer, pid }).success).toBe(false);
      }
    });
  });

  describe('archive field', () => {
    it('accepts a local server archive path', () => {
      const result = createServerSchema.safeParse({
        ...minimalServer,
        archive: '/uploads/servers/archives/6f9619ff-8b86-d011-b42d-00c04fc964ff.zip',
      });
      expect(result.success).toBe(true);
    });

    it('rejects a game archive path', () => {
      expect(
        createServerSchema.safeParse({
          ...minimalServer,
          archive: '/uploads/games/archives/abc.zip',
        }).success,
      ).toBe(false);
    });

    it('rejects an arbitrary URL', () => {
      expect(
        createServerSchema.safeParse({
          ...minimalServer,
          archive: 'https://evil.com/malware.zip',
        }).success,
      ).toBe(false);
    });

    it('rejects path traversal attempts', () => {
      expect(
        createServerSchema.safeParse({
          ...minimalServer,
          archive: '/uploads/servers/archives/../../../etc/passwd.zip',
        }).success,
      ).toBe(false);
    });

    it('rejects non-zip extensions', () => {
      expect(
        createServerSchema.safeParse({
          ...minimalServer,
          archive: '/uploads/servers/archives/abc.tar',
        }).success,
      ).toBe(false);
    });

    it('rejects a filename containing dots', () => {
      expect(
        createServerSchema.safeParse({
          ...minimalServer,
          archive: '/uploads/servers/archives/abc.def.zip',
        }).success,
      ).toBe(false);
    });
  });

  describe('script fields', () => {
    it('rejects a script longer than 100_000 characters', () => {
      const long = 'a'.repeat(100_001);
      for (const field of ['install', 'uninstall', 'play', 'stop', 'query'] as const) {
        expect(createServerSchema.safeParse({ ...minimalServer, [field]: long }).success).toBe(
          false,
        );
      }
    });

    it('accepts a script of exactly 100_000 characters', () => {
      expect(
        createServerSchema.safeParse({ ...minimalServer, install: 'a'.repeat(100_000) }).success,
      ).toBe(true);
    });

    it('accepts serverConfig and every blockly field as objects', () => {
      const result = createServerSchema.safeParse({
        ...minimalServer,
        serverConfig: { key: 'value', nested: { a: 1 } },
        installBlockly: { blocks: [] },
        uninstallBlockly: { blocks: [] },
        playBlockly: { blocks: [] },
        stopBlockly: { blocks: [] },
        queryBlockly: { blocks: [] },
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.serverConfig).toEqual({ key: 'value', nested: { a: 1 } });
        expect(result.data.installBlockly).toEqual({ blocks: [] });
        expect(result.data.queryBlockly).toEqual({ blocks: [] });
      }
    });

    it('rejects a blockly field that is not an object', () => {
      expect(
        createServerSchema.safeParse({ ...minimalServer, installBlockly: 'workspace' }).success,
      ).toBe(false);
    });

    it('accepts null for every script field and preserves it', () => {
      const result = createServerSchema.safeParse({
        ...minimalServer,
        install: null,
        uninstall: null,
        play: null,
        stop: null,
        query: null,
      });
      expect(result.success).toBe(true);
      if (result.success) {
        for (const field of ['install', 'uninstall', 'play', 'stop', 'query'] as const) {
          expect(result.data[field]).toBeNull();
        }
      }
    });

    it('rejects a non-string, non-null script value', () => {
      for (const field of ['install', 'uninstall', 'play', 'stop', 'query'] as const) {
        for (const value of [123, true, {}, [], 1.5]) {
          expect(createServerSchema.safeParse({ ...minimalServer, [field]: value }).success).toBe(
            false,
          );
        }
      }
    });
  });

  it('rejects an invalid status', () => {
    expect(createServerSchema.safeParse({ ...minimalServer, status: 'bogus' }).success).toBe(false);
  });

  it('rejects an invalid installStatus', () => {
    expect(
      createServerSchema.safeParse({ ...minimalServer, installStatus: 'bogus' }).success,
    ).toBe(false);
  });

  it('accepts every documented status and installStatus', () => {
    for (const status of SERVER_STATUSES) {
      expect(createServerSchema.safeParse({ ...minimalServer, status }).success).toBe(true);
    }
    for (const installStatus of SERVER_INSTALL_STATUSES) {
      expect(createServerSchema.safeParse({ ...minimalServer, installStatus }).success).toBe(true);
    }
  });
});

describe('updateServerSchema', () => {
  it('accepts a partial body', () => {
    const result = updateServerSchema.safeParse({ name: 'Renamed' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.name).toBe('Renamed');
      expect(result.data.gameId).toBeUndefined();
    }
  });

  it('accepts a single-field body', () => {
    expect(updateServerSchema.safeParse({ status: 'running' }).success).toBe(true);
  });

  it('rejects an empty object with the "At least one field" refinement', () => {
    const result = updateServerSchema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.message.includes('At least one field'))).toBe(
        true,
      );
    }
  });

  describe('script fields', () => {
    it('accepts null for every script field and preserves it', () => {
      for (const field of ['install', 'uninstall', 'play', 'stop', 'query'] as const) {
        const result = updateServerSchema.safeParse({ [field]: null });
        expect(result.success).toBe(true);
        if (result.success) {
          expect(result.data[field]).toBeNull();
        }
      }
    });

    it('accepts a non-empty string for a script field', () => {
      const result = updateServerSchema.safeParse({ install: 'bash start.sh' });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.install).toBe('bash start.sh');
      }
    });

    it('accepts an empty string for a script field', () => {
      const result = updateServerSchema.safeParse({ play: '' });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.play).toBe('');
      }
    });

    it('rejects a non-string, non-null script value', () => {
      for (const field of ['install', 'uninstall', 'play', 'stop', 'query'] as const) {
        for (const value of [123, true, {}, [], 1.5]) {
          expect(updateServerSchema.safeParse({ [field]: value }).success).toBe(false);
        }
      }
    });
  });
});

describe('listServersSchema', () => {
  it('coerces page, perPage, and agentId from strings', () => {
    const result = listServersSchema.safeParse({ page: '2', perPage: '25', agentId: '7' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.page).toBe(2);
      expect(result.data.perPage).toBe(25);
      expect(result.data.agentId).toBe(7);
    }
  });

  it('accepts omitted params', () => {
    expect(listServersSchema.safeParse({}).success).toBe(true);
  });

  it('rejects a status outside the enum', () => {
    expect(listServersSchema.safeParse({ status: 'bogus' }).success).toBe(false);
  });

  it('rejects perPage over 100', () => {
    expect(listServersSchema.safeParse({ perPage: '101' }).success).toBe(false);
  });

  it('accepts perPage of exactly 100', () => {
    expect(listServersSchema.safeParse({ perPage: '100' }).success).toBe(true);
  });

  it('rejects a non-positive page', () => {
    expect(listServersSchema.safeParse({ page: '0' }).success).toBe(false);
    expect(listServersSchema.safeParse({ page: '-1' }).success).toBe(false);
  });
});

describe('installStatusSchema', () => {
  it('requires isInstalled', () => {
    expect(installStatusSchema.safeParse({}).success).toBe(false);
    expect(installStatusSchema.safeParse({ installStatus: 'idle' }).success).toBe(false);
  });

  it('accepts only isInstalled', () => {
    const result = installStatusSchema.safeParse({ isInstalled: true });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.isInstalled).toBe(true);
      expect(result.data.installStatus).toBeUndefined();
    }
  });

  it('accepts optional installStatus', () => {
    const result = installStatusSchema.safeParse({
      isInstalled: false,
      installStatus: 'installing',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.installStatus).toBe('installing');
    }
  });

  it('ignores agentId; assignment is never taken from the body', () => {
    const result = installStatusSchema.safeParse({ isInstalled: true, agentId: '2' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).not.toHaveProperty('agentId');
  });
});

describe('runStatusSchema', () => {
  it('requires a status', () => {
    expect(runStatusSchema.safeParse({}).success).toBe(false);
    expect(runStatusSchema.safeParse({ currentPlayers: 0 }).success).toBe(false);
  });

  it('accepts a valid status with optional fields, including null pid', () => {
    const result = runStatusSchema.safeParse({
      status: 'running',
      currentPlayers: '3',
      maxPlayers: '16',
      pid: null,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.status).toBe('running');
      expect(result.data.currentPlayers).toBe(3);
      expect(result.data.maxPlayers).toBe(16);
      expect(result.data.pid).toBeNull();
    }
  });

  it('ignores agentId; assignment is never taken from the body', () => {
    const result = runStatusSchema.safeParse({ status: 'running', agentId: '5' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).not.toHaveProperty('agentId');
  });

  it('rejects a bad status', () => {
    expect(runStatusSchema.safeParse({ status: 'bogus' }).success).toBe(false);
  });

  it('rejects out-of-range player counts and pid', () => {
    expect(runStatusSchema.safeParse({ status: 'running', currentPlayers: -1 }).success).toBe(false);
    expect(runStatusSchema.safeParse({ status: 'running', maxPlayers: 0 }).success).toBe(false);
    expect(runStatusSchema.safeParse({ status: 'running', pid: 0 }).success).toBe(false);
  });
});

describe('heartbeatSchema', () => {
  it('accepts an empty body because every field is optional', () => {
    expect(heartbeatSchema.safeParse({}).success).toBe(true);
  });

  it('accepts currentPlayers and a valid status', () => {
    const result = heartbeatSchema.safeParse({ currentPlayers: '4', status: 'running' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.currentPlayers).toBe(4);
      expect(result.data.status).toBe('running');
    }
  });

  it('rejects a bad status', () => {
    expect(heartbeatSchema.safeParse({ status: 'bogus' }).success).toBe(false);
  });
});

describe('serverStatusQuerySchema', () => {
  it('accepts a hostname or IPv4', () => {
    for (const host of ['example.com', 'sub.example.com', 'localhost', '127.0.0.1', '8.8.8.8']) {
      expect(serverStatusQuerySchema.safeParse({ host }).success).toBe(true);
    }
  });

  it('accepts a host of exactly 253 characters', () => {
    expect(serverStatusQuerySchema.safeParse({ host: 'a'.repeat(253) }).success).toBe(true);
  });

  it('allows omitting host', () => {
    expect(serverStatusQuerySchema.safeParse({}).success).toBe(true);
  });

  it('rejects a URL', () => {
    expect(serverStatusQuerySchema.safeParse({ host: 'http://127.0.0.1' }).success).toBe(false);
  });

  it('rejects a host with a port', () => {
    expect(serverStatusQuerySchema.safeParse({ host: 'example.com:27015' }).success).toBe(false);
  });

  it('rejects an empty host', () => {
    expect(serverStatusQuerySchema.safeParse({ host: '' }).success).toBe(false);
  });

  it('rejects a host longer than 253 characters', () => {
    expect(serverStatusQuerySchema.safeParse({ host: 'a'.repeat(254) }).success).toBe(false);
  });

  it('coerces numeric tuning fields', () => {
    const result = serverStatusQuerySchema.safeParse({
      host: 'example.com',
      port: '27015',
      maxRetries: '2',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.port).toBe(27015);
      expect(result.data.maxRetries).toBe(2);
    }
  });

  it('rejects out-of-range tuning fields', () => {
    expect(serverStatusQuerySchema.safeParse({ host: 'example.com', port: 0 }).success).toBe(false);
    expect(serverStatusQuerySchema.safeParse({ host: 'example.com', port: 65_536 }).success).toBe(
      false,
    );
    expect(serverStatusQuerySchema.safeParse({ host: 'example.com', maxRetries: 6 }).success).toBe(
      false,
    );
    expect(
      serverStatusQuerySchema.safeParse({ host: 'example.com', socketTimeout: 30_001 }).success,
    ).toBe(false);
  });
});
