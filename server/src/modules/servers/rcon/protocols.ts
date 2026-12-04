import { Rcon, RconError } from 'rcon-client';

export class RconExecutionError extends Error {
  constructor(public readonly kind: 'authentication' | 'connection' | 'uncertain', message: string) {
    super(message);
  }
}

export interface RconTarget {
  host: string;
  port: number;
  password: string;
}

export interface RconProtocol {
  id: string;
  label: string;
  maxCommandBytes: number;
  validateCommand(command: string): boolean;
  execute(target: RconTarget, command: string): Promise<string>;
}

export function createRconProtocolRegistry(protocols: readonly RconProtocol[]) {
  const entries = new Map(protocols.map((protocol) => [protocol.id, protocol]));
  if (entries.size !== protocols.length) throw new Error('Duplicate RCON protocol ID');
  return {
    get: (id: string) => entries.get(id),
    list: () => [...entries.values()].map(({ id, label }) => ({ id, label })),
  };
}

const registry = createRconProtocolRegistry([
  {
    id: 'source-minecraft',
    label: 'Source / Minecraft TCP RCON',
    maxCommandBytes: 1014,
    validateCommand: () => true,
    async execute(target, command) {
      const client = new Rcon({ ...target, connectTimeout: 5000, timeout: 30000, reconnect: false });
      let connected = false;
      try {
        await client.connect();
        connected = true;
        return await client.send(command);
      } catch (error) {
        if (error instanceof RconError && error.code === 'AUTH_FAILED' && !error.sent) {
          throw new RconExecutionError('authentication', 'RCON authentication failed');
        }
        if (!connected || (error instanceof RconError && !error.sent)) {
          throw new RconExecutionError('connection', 'Could not connect to RCON');
        }
        throw new RconExecutionError('uncertain', 'RCON response was not received; the command may have run');
      } finally {
        await client.end();
      }
    },
  },
]);

export function getRconProtocol(id: string): RconProtocol | undefined {
  return registry.get(id);
}

export function listRconProtocols() {
  return registry.list();
}