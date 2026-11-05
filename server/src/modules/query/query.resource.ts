import { Resource } from '../../shared/resources/resource';
import type { NormalizedStatus } from './gamedig.service';

export class GameStatusResource extends Resource<NormalizedStatus> {
  toArray() {
    return {
      online: this.data.online,
      type: this.data.type,
      host: this.data.host,
      port: this.data.port,
      name: this.data.name,
      map: this.data.map,
      password: this.data.password,
      playerCount: this.data.playerCount,
      maxPlayers: this.data.maxPlayers,
      players: this.data.players,
      bots: this.data.bots,
      connect: this.data.connect,
      ping: this.data.ping,
      version: this.data.version,
      queriedAt: this.data.queriedAt,
      cached: this.data.cached,
    };
  }
}
