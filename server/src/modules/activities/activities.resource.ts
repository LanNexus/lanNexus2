import { Resource } from '../../shared/resources/resource';
import type { Activity } from '../../db/schema';

interface ActivityData extends Activity {
  gameName?: string | null;
  gameIcon?: string | null;
  gameHeroImage?: string | null;
}

export class ActivityResource extends Resource<ActivityData> {
  toArray() {
    return {
      id: this.data.id,
      title: this.data.title,
      description: this.data.description,
      startTime: this.data.startTime,
      endTime: this.data.endTime,
      gameId: this.data.gameId,
      eventId: this.data.eventId,
      gameName: this.data.gameName ?? null,
      gameIcon: this.data.gameIcon ?? null,
      gameHeroImage: this.data.gameHeroImage ?? null,
      createdAt: this.data.createdAt,
      updatedAt: this.data.updatedAt,
    };
  }
}
