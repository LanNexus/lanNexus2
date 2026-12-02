import { Resource } from '@/shared/resources/resource';
import type { MatchmakingConnection } from '@/modules/servers/servers.matchmaking.validation';

export interface PlayerServer {
  serverId: number;
  gameId: string;
  name: string;
  status: string;
  installStatus: string;
  agentStatus: string | null;
  ipAddress: string | null;
  serverPort: number | null;
  currentPlayers: number | null;
  maxPlayers: number | null;
  canAttemptJoin: boolean;
  requiresJoinLink?: boolean;
}

export class MatchmakingServerResource extends Resource<PlayerServer> {
  toArray() {
    return {
      serverId: this.data.serverId,
      gameId: this.data.gameId,
      name: this.data.name,
      status: this.data.status,
      installStatus: this.data.installStatus,
      agentStatus: this.data.agentStatus,
      ipAddress: this.data.ipAddress,
      serverPort: this.data.serverPort,
      currentPlayers: this.data.currentPlayers,
      maxPlayers: this.data.maxPlayers,
      canAttemptJoin: this.data.canAttemptJoin,
      ...(this.data.requiresJoinLink ? { requiresJoinLink: true } : {}),
    };
  }
}

export class MatchmakingConnectionResource extends Resource<MatchmakingConnection> {
  toArray() {
    return {
      gameId: this.data.gameId,
      serverId: this.data.serverId,
      ipAddress: this.data.ipAddress,
      serverPort: this.data.serverPort,
      connect: this.data.connect,
      ...(this.data.joinLink ? { joinLink: this.data.joinLink } : {}),
      currentPlayers: this.data.currentPlayers,
      maxPlayers: this.data.maxPlayers,
      queriedAt: this.data.queriedAt,
      verified: this.data.verified,
    };
  }
}
