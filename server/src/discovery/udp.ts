import { createSocket, type Socket } from 'node:dgram';
import { logger } from '@/shared/utils/logger';

export const DISCOVERY_PORT = 50000;
const DISCOVERY_REQUEST = Buffer.from('lannexus://get_ip');

export interface ServerInfo {
  protocol: 'http';
  port: number;
  serverName: string;
  version: string;
  maintenance: boolean;
}

export function startUdpDiscovery(info: ServerInfo, port = DISCOVERY_PORT): Promise<Socket> {
  const socket = createSocket('udp4');

  socket.on('message', (message, remote) => {
    if (!message.equals(DISCOVERY_REQUEST)) return;

    const response = Buffer.from(JSON.stringify(info));
    socket.send(response, remote.port, remote.address, (error) => {
      if (error) logger.error('UDP discovery reply failed', { error: error.message });
    });
  });

  return new Promise((resolve, reject) => {
    const onBindError = (error: Error) => {
      socket.close();
      reject(error);
    };
    socket.once('error', onBindError);
    socket.bind(port, '0.0.0.0', () => {
      socket.off('error', onBindError);
      socket.on('error', (error) => {
        logger.error('UDP discovery socket error', { error: error.message });
      });
      logger.info('UDP discovery listening', { port: socket.address().port });
      resolve(socket);
    });
  });
}
