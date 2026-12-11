import { Resource } from '../../shared/resources/resource';
import type { Game } from '../../db/schema';
import { composeGameLaunch } from '@/modules/games/game-launch';

/**
 * Serializes a game for API responses.
 * Maps DB snake_case columns to camelCase fields.
 * Image paths are returned as full URLs.
 */
export class GameResource extends Resource<Game> {
  toArray() {
    return {
      id: this.data.id,
      steamGridDbId: this.data.steamGridDbId,
      steamAppId: this.data.steamAppId,
      rawgId: this.data.rawgId,
      igdbId: this.data.igdbId,
      sourceRepoId: this.data.sourceRepoId,
      sourceGameId: this.data.sourceGameId,
      sourceRepoGeneration: this.data.sourceRepoGeneration,
      sourceRevision: this.data.sourceRevision,
      sourceRevisionDigest: this.data.sourceRevisionDigest,
      name: this.data.name,
      description: this.data.description,
      icon: this.data.icon,
      logo: this.data.logo,
      headerImage: this.data.headerImage,
      imageCard: this.data.imageCard,
      heroImage: this.data.heroImage,
      // ClientV2 selects archive installation only for the exact type "Custom".
      type: this.data.archive?.trim() ? 'Custom' : this.data.type,
      storedType: this.data.type,
      platform: this.data.platform,
      status: this.data.status,
      needsKey: this.data.needsKey,
      executable: this.data.executable,
      executables: this.data.executables ?? [],
      archive: this.data.archive,
      gamedigType: this.data.gamedigType,
      queryPort: this.data.queryPort,
      install: this.data.install,
      uninstall: this.data.uninstall,
      prePlay: this.data.prePlay,
      play: composeGameLaunch(this.data.prePlay, this.data.play),
      join: composeGameLaunch(this.data.prePlay, this.data.join),
      playCommand: this.data.play,
      joinCommand: this.data.join,
      stop: this.data.stop,
      query: this.data.query,
      installBlockly: this.data.installBlockly,
      uninstallBlockly: this.data.uninstallBlockly,
      prePlayBlockly: this.data.prePlayBlockly,
      playBlockly: this.data.playBlockly,
      joinBlockly: this.data.joinBlockly,
      stopBlockly: this.data.stopBlockly,
      queryBlockly: this.data.queryBlockly,
      createdAt: this.data.createdAt,
      updatedAt: this.data.updatedAt,
    };
  }
}
