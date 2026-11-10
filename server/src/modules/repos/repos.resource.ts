import { Resource } from '../../shared/resources/resource';
import type { Repo } from '../../db/schema';

export class RepoResource extends Resource<Repo> {
  toArray() {
    return {
      id: this.data.id,
      name: this.data.name,
      baseUrl: this.data.baseUrl,
      // The raw token is never serialized; clients only learn whether one is set.
      hasAuthToken: Boolean(this.data.authToken),
      createdAt: this.data.createdAt,
      updatedAt: this.data.updatedAt,
    };
  }
}
