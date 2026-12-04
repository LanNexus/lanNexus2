import type { Request } from 'express';
import { games as gamedigGames } from 'gamedig';
import { plutoniumT5Port, plutoniumT5Type } from '@/modules/query/plutonium-t5';
import { queryGameServer } from './gamedig.service';
import { GameStatusResource } from './query.resource';
import type { QueryGameServerInput } from './query.validation';

export async function queryGameServerHandler(req: Request) {
  const input = req.body as QueryGameServerInput;
  const status = await queryGameServer(input);
  return GameStatusResource.make(status);
}

/**
 * List all GameDig-supported protocols with their display names and default
 * ports. Used by the game finder's Match step to populate a type picker.
 */
export async function listGameDigTypes() {
  const items = Object.entries(gamedigGames)
    .map(([type, game]) => ({
      type,
      name: game.name ?? type,
      port: (game.options?.port as number | undefined) ?? null,
    }));
  items.push({ type: plutoniumT5Type, name: 'Call of Duty: Black Ops (Plutonium T5 LAN)', port: plutoniumT5Port });
  items.sort((a, b) => a.name.localeCompare(b.name));

  return { items };
}
