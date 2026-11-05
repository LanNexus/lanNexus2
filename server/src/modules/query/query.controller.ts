import type { Request } from 'express';
import { queryGameServer } from './gamedig.service';
import { GameStatusResource } from './query.resource';
import type { QueryGameServerInput } from './query.validation';

export async function queryGameServerHandler(req: Request) {
  const input = req.body as QueryGameServerInput;
  const status = await queryGameServer(input);
  return GameStatusResource.make(status);
}
