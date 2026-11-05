import type { Request } from 'express';
import type { Role } from './roles';

export type AuthUser = NonNullable<Request['user']>;

export type Permission<Ctx extends readonly unknown[] = []> = (
  user: AuthUser,
  ...context: Ctx
) => boolean | Promise<boolean>;

export type ContextValue<T> = T | ((req: Request) => T);

/** Create a permission that checks if the user has at least the given role. */
export function role(minRole: Role): Permission<[]> {
  return (user) => {
    const hierarchy: Record<string, number> = { user: 0, moderator: 1, admin: 2 };
    return (hierarchy[user.role] ?? 0) >= (hierarchy[minRole] ?? 0);
  };
}

/** Create a permission that checks for an exact role match. */
export function isRole(role: Role): Permission<[]> {
  return (user) => user.role === role;
}
