import { expect, test } from 'bun:test';
import { createSocket } from 'node:dgram';
import { discoverController } from '../src/api/discovery';

function reply(port: number, maintenance = false): string {
  return JSON.stringify({ protocol: 'http', port, serverName: 'Test', version: '1.0.0', maintenance });
}

async function discoverWithReplies(replies: string[], address?: string): Promise<string> {
  const responder = createSocket('udp4');
  await new Promise<void>((resolve, reject) => {
    responder.once('error', reject);
    responder.bind(0, '127.0.0.1', resolve);
  });
  try {
    responder.on('message', (request, remote) => {
      if (request.toString() !== 'lannexus://get_ip') return;
      for (const response of replies) responder.send(response, remote.port, remote.address);
    });
    return await discoverController(responder.address().port, address);
  } finally {
    responder.close();
  }
}

test('finds a same-host controller, ignoring invalid, maintenance, and duplicate replies', async () => {
  await expect(discoverWithReplies(['not JSON', reply(65536), reply(3000, true), reply(80), reply(80)]))
    .resolves.toBe('http://127.0.0.1:80');
});

test('reports an actionable error when no available controller replies', async () => {
  await expect(discoverWithReplies([], '127.0.0.1'))
    .rejects.toThrow(/No available LanNexus controller replied.*--server or AGENT_SERVER/);
});

test('requires an explicit controller when distinct controllers reply', async () => {
  await expect(discoverWithReplies([reply(3000), reply(3001)], '127.0.0.1'))
    .rejects.toThrow(/Multiple LanNexus controllers replied.*--server or AGENT_SERVER/);
});
