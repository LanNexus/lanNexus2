import type { ServerConfigField } from '@/modules/servers/servers.config';
import type { RepoUploadJob } from '@/modules/repos/upload-jobs.service';
import type { RepoImportJob } from '@/modules/repos/import-jobs.service';
import type { EventTicketType } from '@/modules/events/events.validation';

/**
 * All WebSocket event types broadcast to clients.
 * Events are categorized by domain: game CRUD, activity CRUD, event CRUD, and key operations.
 */

/** Shape of a serialized game as returned by GameResource.make() */
export interface SerializedGame {
  id: string;
  steamGridDbId: string | null;
  steamAppId: string | null;
  rawgId: string | null;
  igdbId: string | null;
  sourceRepoId: number | null;
  sourceGameId: string | null;
  sourceRepoGeneration: string | null;
  sourceRevision: number | null;
  sourceRevisionDigest: string | null;
  name: string;
  description: string | null;
  icon: string | null;
  logo: string | null;
  headerImage: string | null;
  imageCard: string | null;
  heroImage: string | null;
  type: string;
  storedType: string;
  platform: 'steam' | 'archive';
  status: string;
  needsKey: boolean;
  executable: string | null;
  executables: string[];
  gamedigType: string | null;
  queryPort: number | null;
  install: string | null;
  uninstall: string | null;
  prePlay: string | null;
  prePlayBlockly: Record<string, unknown> | null;
  playCommand: string | null;
  joinCommand: string | null;
  play: string | null;
  join: string | null;
  stop: string | null;
  query: string | null;
  installBlockly: Record<string, unknown> | null;
  uninstallBlockly: Record<string, unknown> | null;
  playBlockly: Record<string, unknown> | null;
  joinBlockly: Record<string, unknown> | null;
  stopBlockly: Record<string, unknown> | null;
  queryBlockly: Record<string, unknown> | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Shape of a serialized server as returned by ServerResource.make() */
export interface SerializedServer {
  id: number;
  name: string;
  description: string | null;
  nameAuto: boolean;
  gameId: string;
  agentId: number | null;
  sourceRepoId: number | null;
  sourceServerId: string | null;
  sourceRepoGeneration: string | null;
  sourceRevision: number | null;
  sourceRevisionDigest: string | null;
  archive: string | null;
  archiveChecksum: string | null;
  executable: string | null;
  steamAppId: string | null;
  gamedigType: string | null;
  queryPort: number | null;
  serverPort: number | null;
  maxPlayers: number | null;
  serverConfig: Record<string, unknown> | null;
  serverConfigFields: ServerConfigField[] | null;
  status: string;
  installStatus: string;
  isInstalled: boolean;
  pid: number | null;
  currentPlayers: number | null;
  autoStart: boolean;
  install: string | null;
  uninstall: string | null;
  play: string | null;
  stop: string | null;
  query: string | null;
  installBlockly: Record<string, unknown> | null;
  uninstallBlockly: Record<string, unknown> | null;
  playBlockly: Record<string, unknown> | null;
  stopBlockly: Record<string, unknown> | null;
  queryBlockly: Record<string, unknown> | null;
  gameName: string | null;
  agentName: string | null;
  agentIp: string | null;
  agentStatus: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Shape of a serialized agent as returned by AgentResource.make() */
export interface SerializedAgent {
  id: number;
  name: string;
  os: string;
  hostname: string | null;
  ip: string;
  apiPort: number | null;
  status: string;
  version: string | null;
  lastSeen: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Shape of a serialized agent log as returned by AgentLogResource.make() */
export interface SerializedAgentLog {
  id: number;
  agentId: number;
  timestamp: Date | string;
  level: string;
  message: string;
  createdAt: Date | string;
}

/** Shape of a serialized key as returned by KeyResource.make() */
export interface SerializedKey {
  id: number;
  key: string;
  claimedBy: number | null;
  claimedByName: string | null;
  claimedAt: Date | string | null;
  createdAt: Date | string;
}

/** Shape of a serialized play session as returned by PlaySessionResource.make() */
export interface SerializedPlaySession {
  id: number;
  gameId: string;
  gameName: string;
  userId: number;
  userName: string;
  userEmail: string | null;
  startedAt: Date | string;
  endedAt: Date | string | null;
  duration: number | null;
}

/** Shape of a serialized activity as returned by ActivityResource.make() */
export interface SerializedActivity {
  id: string;
  title: string;
  description: string | null;
  startTime: Date | string;
  endTime: Date | string;
  gameId: string | null;
  eventId: string | null;
  gameName: string | null;
  gameIcon: string | null;
  gameHeroImage: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Shape of a serialized event as returned by EventResource.make() */
export interface SerializedEvent {
  id: string;
  name: string;
  description: string | null;
  venue: string | null;
  prices: string | null;
  ticketTypes: EventTicketType[];
  logoUrl: string | null;
  startDate: string;
  endDate: string;
  activityCount: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export type WSEvent =
  | { type: 'repo:upload:updated'; payload: { instanceId: string; job: RepoUploadJob } }
  | { type: 'repo:server-upload:updated'; payload: { instanceId: string; job: RepoUploadJob } }
  | { type: 'repo:import:updated'; payload: { instanceId: string; job: RepoImportJob } }
  | { type: 'connection:ready'; payload: Record<string, never> }
  | { type: 'game:created'; payload: SerializedGame }
  | { type: 'game:updated'; payload: SerializedGame }
  | { type: 'game:deleted'; payload: { id: string } }
  | { type: 'key:added'; payload: { gameId: string; key: SerializedKey } }
  | { type: 'key:claimed'; payload: { gameId: string; keyId: number; userId: number } }
  | { type: 'key:assigned'; payload: { gameId: string; key: SerializedKey } }
  | { type: 'key:unassigned'; payload: { gameId: string; keyId: number } }
  | { type: 'key:deleted'; payload: { gameId: string; keyId: number } }
  | { type: 'session:started'; payload: { gameId: string; session: SerializedPlaySession } }
  | { type: 'session:updated'; payload: { gameId: string; session: SerializedPlaySession } }
  | { type: 'session:ended'; payload: { gameId: string; sessionId: number; userId: number } }
  | { type: 'activity:created'; payload: SerializedActivity }
  | { type: 'activity:updated'; payload: SerializedActivity }
  | { type: 'activity:deleted'; payload: { id: string } }
  | { type: 'event:created'; payload: SerializedEvent }
  | { type: 'event:updated'; payload: SerializedEvent }
  | { type: 'event:deleted'; payload: { id: string } }
  | { type: 'server:created'; payload: SerializedServer }
  | { type: 'server:updated'; payload: SerializedServer }
  | { type: 'server:deleted'; payload: { id: number } }
  | {
      type: 'server:status';
      payload: {
        id: number;
        status?: string;
        installStatus?: string;
        isInstalled?: boolean;
        autoStart?: boolean;
        currentPlayers?: number | null;
        pid?: number | null;
        agentId?: number | null;
      };
    }
  | { type: 'agent:offline'; payload: { id: number } }
  | { type: 'agent:online'; payload: { id: number } }
  | { type: 'agent:updated'; payload: SerializedAgent }
  | { type: 'agent:log'; payload: SerializedAgentLog }
  | {
      type: 'server:ready';
      payload: { gameId: string; server: SerializedServer; ipAddress: string; serverPort: number };
    }
  | { type: 'server:unavailable'; payload: { gameId: string } };
