import { createSocket } from 'node:dgram';
import { z } from 'zod';

const DISCOVERY_PORT = 50000;
const DISCOVERY_REQUEST = 'lannexus://get_ip';
const DISCOVERY_WINDOW_MS = 1_500;
const CONTROLLER_OVERRIDE = 'Set --server or AGENT_SERVER to specify the controller.';

const replySchema = z.object({
  protocol: z.literal('http'),
  port: z.number().int().min(1).max(65_535),
  serverName: z.string(),
  version: z.string(),
  maintenance: z.boolean(),
});

export async function discoverController(port = DISCOVERY_PORT, address?: string): Promise<string> {
  const controller = address === undefined
    ? await probeControllers(port, '255.255.255.255') ?? await probeControllers(port, '127.0.0.1')
    : await probeControllers(port, address);
  if (controller === null) {
    throw new Error(`No available LanNexus controller replied on UDP port ${port}. ${CONTROLLER_OVERRIDE}`);
  }
  return controller;
}

/** Use the reply's source address and advertised API port. */
function probeControllers(port: number, address: string): Promise<string | null> {
  const socket = createSocket('udp4');
  return new Promise((resolve, reject) => {
    let controller: string | null = null;
    let settled = false;

    function finish(error?: Error): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();

      if (error !== undefined) reject(error);
      else resolve(controller);
    }

    const timer = setTimeout(finish, DISCOVERY_WINDOW_MS);
    const failSocket = (error: Error) => finish(
      new Error(`LAN controller discovery failed: ${error.message}. ${CONTROLLER_OVERRIDE}`),
    );

    socket.on('error', failSocket);
    socket.on('message', (message, remote) => {
      if (remote.port !== port || message.length > 4096) return;

      let json: unknown;
      try {
        json = JSON.parse(message.toString('utf8'));
      } catch {
        return;
      }

      const reply = replySchema.safeParse(json);
      if (!reply.success || reply.data.maintenance) return;
      const url = `http://${remote.address}:${reply.data.port}`;
      if (controller !== null && controller !== url) {
        finish(new Error(`Multiple LanNexus controllers replied (${controller}, ${url}). ${CONTROLLER_OVERRIDE}`));
        return;
      }
      controller = url;
    });

    const bindAddress = address === '127.0.0.1' ? address : '0.0.0.0';
    socket.bind(0, bindAddress, () => {
      try {
        socket.setBroadcast(true);
        socket.send(DISCOVERY_REQUEST, port, address, error => {
          if (error) failSocket(error);
        });
      } catch (error) {
        if (error instanceof Error) failSocket(error);
        else finish(new Error(`LAN controller discovery failed. ${CONTROLLER_OVERRIDE}`));
      }
    });
  });
}
