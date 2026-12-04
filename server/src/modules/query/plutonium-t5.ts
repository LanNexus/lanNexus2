import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { performance } from 'node:perf_hooks';
import { env } from '@/config';
import type { NormalizedStatus, QueryOptions } from '@/modules/query/gamedig.service';
import { isPrivateAddress } from '@/modules/repos/importer/remote-fetch';
import { BadRequestError } from '@/shared/errors';

export const plutoniumT5Type = 'plutonium-t5';
export const plutoniumT5Port = 28960;
const header = '\xff\xff\xff\xffinfoResponse\n';
const request = Buffer.from('\xff\xff\xff\xffgetinfo lannexus', 'latin1');

export async function queryPlutoniumT5(options: QueryOptions): Promise<NormalizedStatus> {
  const port = options.port ?? plutoniumT5Port;
  const { address } = await lookup(options.host, { family: 4 });
  if (env.GAMEDIG_SSRF_DENY_PRIVATE && isPrivateAddress(address)) {
    throw new BadRequestError('Host resolves to a private or reserved address');
  }
  const start = performance.now();
  const info = await new Promise<Map<string, string>>((resolve, reject) => {
    const socket = createSocket('udp4');
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error('Plutonium T5 query timed out'));
    }, Math.min(options.socketTimeout ?? 2_000, options.attemptTimeout ?? 10_000));
    socket.once('error', (error) => {
      clearTimeout(timeout);
      socket.close();
      reject(error);
    });
    socket.on('message', (message) => {
      if (message.length > 4096) return;
      const response = message.toString('latin1');
      if (!response.startsWith(header)) return;
      const fields = response.slice(header.length).replace(/\0+$/, '').split('\\');
      if (fields[0] === '') fields.shift();
      if (fields.length % 2 !== 0) return;
      const values = new Map<string, string>();
      for (let index = 0; index < fields.length; index += 2) {
        values.set(fields[index]!, fields[index + 1]!);
      }
      const players = values.get('clients') ?? '';
      const capacity = values.get('com_maxclients') ?? '';
      if (!values.get('mapname') || !/^\d{1,4}$/.test(players) || !/^[1-9]\d{0,3}$/.test(capacity)) return;
      clearTimeout(timeout);
      socket.close();
      resolve(values);
    });
    socket.connect(port, address, () => socket.send(request));
  });
  return {
    online: true,
    type: plutoniumT5Type,
    host: options.host,
    port,
    name: info.get('hostname') ?? '',
    map: info.get('mapname')!,
    password: info.get('pswrd') === '1',
    playerCount: Number(info.get('clients')),
    maxPlayers: Number(info.get('com_maxclients')),
    players: [],
    bots: [],
    connect: `${address}:${port}`,
    ping: Math.round(performance.now() - start),
    version: '',
    queriedAt: new Date().toISOString(),
    cached: false,
  };
}
