import { Resource } from '../../shared/resources/resource';
import type { Game } from '../../db/schema';

/**
 * Serializes a game for API responses.
 * Maps DB snake_case columns to camelCase fields.
 * Image paths are returned as full URLs.
 */
export class GameResource extends Resource<Game> {
  toArray() {
    return {
      id: this.data.id,
      name: this.data.name,
      description: this.data.description,
      icon: this.data.icon,
      logo: this.data.logo,
      headerImage: this.data.headerImage,
      imageCard: this.data.imageCard,
      heroImage: this.data.heroImage,
      type: this.data.type,
      status: this.data.status,
      needsKey: this.data.needsKey,
      executable: this.data.executable,
      executables: this.data.executables ?? [],
      createdAt: this.data.createdAt,
      updatedAt: this.data.updatedAt,
    };
  }
}
