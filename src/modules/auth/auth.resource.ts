import { Resource } from '../../shared/resources/resource';

/** Fields we're willing to expose for a user in API responses. */
export type UserSerializable = {
  id: number;
  email: string;
  displayName: string | null;
  role?: string;
  createdAt?: Date;
};

/**
 * Serializes a user for API responses.
 * Strips sensitive fields (password_hash) and returns a clean shape.
 *
 * Works with both full DB rows and the SessionUser from auth middleware.
 */
export class UserResource extends Resource<UserSerializable> {
  toArray() {
    const { id, email, displayName, role, createdAt } = this.data;

    const result: Record<string, unknown> = { id, email, displayName };

    if (role !== undefined) result.role = role;
    if (createdAt !== undefined) result.createdAt = createdAt;

    return result;
  }
}
