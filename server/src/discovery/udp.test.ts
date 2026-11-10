import { describe, expect, it } from 'bun:test';
import { createSocket, type Socket } from 'node:dgram';
import { once } from 'node:events';
import { DISCOVERY_PORT, startUdpDiscovery, type ServerInfo } from '@/discovery/udp';

const info: ServerInfo = {
  protocol: 'http',
  port: 3123,
  serverName: 'LAN Test Server',
  version: '0.1.0',
  maintenance: false,
};

async function bindClient(): Promise<Socket> {
  const socket = createSocket('udp4');
  const listening = once(socket, 'listening');
  socket.bind(0, '127.0.0.1');
  await listening;
  return socket;
}

describe('UDP discovery', () => {
  it('uses the native client discovery port', () => {
    expect(DISCOVERY_PORT).toBe(50000);
  });

  it('replies to repeated native client probes with the expected JSON and API port', async () => {
    const server = await startUdpDiscovery(info, 0);
    const client = await bindClient();
    try {
      expect(server.address().address).toBe('0.0.0.0');
      for (let i = 0; i < 2; i++) {
        const reply = once(client, 'message', { signal: AbortSignal.timeout(2000) });
        client.send('lannexus://get_ip', server.address().port, '127.0.0.1');
        const [message, remote] = await reply;
        expect(JSON.parse(message.toString())).toEqual(info);
        expect(remote.address).toBe('127.0.0.1');
        expect(remote.port).toBe(server.address().port);
      }
    } finally {
      client.close();
      server.close();
    }
  });

  it('ignores malformed and unrelated probes', async () => {
    const server = await startUdpDiscovery(info, 0);
    const client = await bindClient();
    const replies: Buffer[] = [];
    client.on('message', (message) => replies.push(message));
    try {
      for (const message of ['', '{}', 'lanlauncher://get_ip', 'lannexus://get_ip\n', 'lannexus://get_ip-extra']) {
        client.send(message, server.address().port, '127.0.0.1');
      }
      await Bun.sleep(100);
      expect(replies).toHaveLength(0);
    } finally {
      client.close();
      server.close();
    }
  });

  it('uses the current branding name on each probe without restarting', async () => {
    let serverName = 'Original Server';
    const server = await startUdpDiscovery({
      ...info,
      get serverName() { return serverName; },
    }, 0);
    const client = await bindClient();
    try {
      for (const name of ['Original Server', 'Friday LAN']) {
        serverName = name;
        const reply = once(client, 'message', { signal: AbortSignal.timeout(2000) });
        client.send('lannexus://get_ip', server.address().port, '127.0.0.1');
        const [message] = await reply;
        expect(JSON.parse(message.toString()).serverName).toBe(name);
      }
    } finally {
      client.close();
      server.close();
    }
  });

  it('rejects bind conflicts and releases its port when closed', async () => {
    const server = await startUdpDiscovery(info, 0);
    const port = server.address().port;
    try {
      // Windows may report EACCES rather than EADDRINUSE for an occupied UDP port.
      await expect(startUdpDiscovery(info, port)).rejects.toThrow();
    } finally {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }

    const restarted = await startUdpDiscovery(info, port);
    restarted.close();
  });
});
