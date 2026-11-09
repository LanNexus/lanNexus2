import { Resource } from '../../shared/resources/resource';

/** Fields we're willing to expose for a user in API responses. */
export type UserSerializable = {
  id: number;
  email: string | null;
  displayName: string | null;
  avatarOptions?: unknown;
  themeMode?: string;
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
    const { id, email, displayName, avatarOptions, themeMode, role, createdAt } = this.data;

    const result: Record<string, unknown> = { id, email, displayName };

    if (avatarOptions !== undefined) result.avatarOptions = avatarOptions;
    if (themeMode !== undefined) result.themeMode = themeMode;
    if (role !== undefined) result.role = role;
    if (createdAt !== undefined) result.createdAt = createdAt;

    return result;
  }
}
