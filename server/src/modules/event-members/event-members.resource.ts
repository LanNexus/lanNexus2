import { Resource } from '../../shared/resources/resource';

interface EventMemberData {
  id: number;
  userId: number;
  displayName: string | null;
  email: string | null;
  role: string;
  avatarOptions: unknown;
  createdAt: string | Date;
}

export class EventMemberResource extends Resource<EventMemberData> {
  toArray() {
    return {
      id: this.data.id,
      userId: this.data.userId,
      displayName: this.data.displayName,
      email: this.data.email,
      role: this.data.role,
      avatarOptions: this.data.avatarOptions,
      joinedAt: this.data.createdAt,
    };
  }
}
