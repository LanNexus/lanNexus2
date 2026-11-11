import { Resource } from '../../shared/resources/resource';

interface SessionRow {
  id: number;
  gameId: string;
  userId: number;
  startedAt: Date;
  endedAt: Date | null;
  trackedSeconds?: number | null;
}

interface SessionData extends SessionRow {
  gameName: string;
  gameIcon: string | null;
  userName: string;
  userEmail: string | null;
  avatarOptions: Record<string, unknown> | null;
  duration: number | null;
}

export class PlaySessionResource extends Resource<SessionData> {
  toArray() {
    return {
      id: this.data.id,
      gameId: this.data.gameId,
      gameName: this.data.gameName,
      gameIcon: this.data.gameIcon,
      userId: this.data.userId,
      userName: this.data.userName,
      userEmail: this.data.userEmail,
      avatarOptions: this.data.avatarOptions,
      startedAt: this.data.startedAt,
      endedAt: this.data.endedAt,
      duration: this.data.duration,
    };
  }

  static fromRow(
    this: new (data: SessionData) => PlaySessionResource,
    row: SessionRow,
    gameName: string,
    gameIcon: string | null,
    userName: string,
    userEmail: string | null,
    avatarOptions: Record<string, unknown> | null,
  ) {
    const endedAt = row.endedAt;
    const duration = row.trackedSeconds ?? (endedAt
      ? Math.round((endedAt.getTime() - row.startedAt.getTime()) / 1000)
      : null);

    return new this({
      ...row,
      gameName,
      gameIcon,
      userName,
      userEmail,
      avatarOptions,
      duration,
    }).toArray();
  }
}
