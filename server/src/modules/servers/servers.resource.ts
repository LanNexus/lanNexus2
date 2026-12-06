import { Resource } from '../../shared/resources/resource';
import type { Server, ServerConfig } from '../../db/schema';
import { ROLES } from '@/shared/permissions';

export function hideServerScripts<T extends object>(server: T) {
  return {
    ...server,
    install: null, uninstall: null, play: null, stop: null, query: null,
    installBlockly: null, uninstallBlockly: null, playBlockly: null, stopBlockly: null, queryBlockly: null,
  };
}

/** A server row optionally joined with its game/agent names for list views. */
export type ServerWithRelations = Server & {
  gameName?: string | null;
  agentName?: string | null;
  agentIp?: string | null;
  agentStatus?: string | null;
};

export class ServerResource extends Resource<ServerWithRelations> {
  static forViewer(server: ServerWithRelations, role: string | undefined) {
    const resource = ServerResource.make(server);
    return role === ROLES.ADMIN ? resource : hideServerScripts(resource);
  }

  toArray() {
    return {
      id: this.data.id,
      name: this.data.name,
      description: this.data.description,
      nameAuto: this.data.nameAuto,
      gameId: this.data.gameId,
      agentId: this.data.agentId,
      sourceRepoId: this.data.sourceRepoId,
      sourceServerId: this.data.sourceServerId,
      sourceRepoGeneration: this.data.sourceRepoGeneration,
      sourceRevision: this.data.sourceRevision,
      sourceRevisionDigest: this.data.sourceRevisionDigest,
      archive: this.data.archive,
      archiveChecksum: this.data.archiveChecksum,
      executable: this.data.executable,
      steamAppId: this.data.steamAppId,
      gamedigType: this.data.gamedigType,
      queryPort: this.data.queryPort,
      serverPort: this.data.serverPort,
      maxPlayers: this.data.maxPlayers,
      serverConfig: this.data.serverConfig,
      serverConfigFields: this.data.serverConfigFields ?? null,
      status: this.data.status,
      installStatus: this.data.installStatus,
      isInstalled: this.data.isInstalled,
      pid: this.data.pid,
      currentPlayers: this.data.currentPlayers,
      autoStart: this.data.autoStart,
      install: this.data.install,
      uninstall: this.data.uninstall,
      play: this.data.play,
      stop: this.data.stop,
      query: this.data.query,
      installBlockly: this.data.installBlockly,
      uninstallBlockly: this.data.uninstallBlockly,
      playBlockly: this.data.playBlockly,
      stopBlockly: this.data.stopBlockly,
      queryBlockly: this.data.queryBlockly,
      gameName: this.data.gameName ?? null,
      agentName: this.data.agentName ?? null,
      agentIp: this.data.agentIp ?? null,
      agentStatus: this.data.agentStatus ?? null,
      createdAt: this.data.createdAt,
      updatedAt: this.data.updatedAt,
    };
  }
}

export class ServerConfigResource extends Resource<ServerConfig> {
  toArray() {
    return {
      id: this.data.id,
      serverId: this.data.serverId,
      name: this.data.name,
      description: this.data.description,
      filename: this.data.filename,
      url: this.data.url,
      size: this.data.size,
      createdAt: this.data.createdAt,
    };
  }
}
