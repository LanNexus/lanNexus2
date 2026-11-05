import { Resource } from '../../shared/resources/resource';

interface KeyData {
  id: number;
  key: string;
  claimedBy: number | null;
  claimedByName: string | null;
  claimedAt: Date | null;
  createdAt: Date;
}

export class KeyResource extends Resource<KeyData> {
  toArray() {
    return {
      id: this.data.id,
      key: this.data.key,
      claimedBy: this.data.claimedBy,
      claimedByName: this.data.claimedByName,
      claimedAt: this.data.claimedAt,
      createdAt: this.data.createdAt,
    };
  }
}
