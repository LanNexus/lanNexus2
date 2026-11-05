import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { Permission, ContextValue, AuthUser } from './types';
import { ForbiddenError, UnauthorizedError } from '../errors';

function resolveContext<T>(value: ContextValue<T>, req: Request): T {
  return typeof value === 'function' ? (value as (req: Request) => T)(req) : value;
}

function authorize(permission: Permission): RequestHandler;

function authorize<T1>(
  permission: Permission<[T1]>,
  arg1: ContextValue<T1>,
): RequestHandler;

function authorize<T1, T2>(
  permission: Permission<[T1, T2]>,
  arg1: ContextValue<T1>,
  arg2: ContextValue<T2>,
): RequestHandler;

function authorize(
  permission: (user: AuthUser, ...args: unknown[]) => boolean | Promise<boolean>,
  ...args: ContextValue<unknown>[]
): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(new UnauthorizedError('Authentication required'));
    }

    try {
      const resolved = args.map((a) => resolveContext(a, req));
      const allowed = await permission(req.user, ...resolved);

      if (!allowed) {
        return next(
          new ForbiddenError('You do not have permission to perform this action'),
        );
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function anyOf<Ctx extends readonly unknown[]>(
  ...permissions: Permission<Ctx>[]
): (user: AuthUser, ...context: Ctx) => Promise<boolean> {
  return async (user, ...context) => {
    for (const perm of permissions) {
      if (await perm(user, ...context)) return true;
    }
    return false;
  };
}

export function allOf<Ctx extends readonly unknown[]>(
  ...permissions: Permission<Ctx>[]
): (user: AuthUser, ...context: Ctx) => Promise<boolean> {
  return async (user, ...context) => {
    for (const perm of permissions) {
      if (!(await perm(user, ...context))) return false;
    }
    return true;
  };
}

export function not<Ctx extends readonly unknown[]>(
  permission: Permission<Ctx>,
): (user: AuthUser, ...context: Ctx) => Promise<boolean> {
  return async (user, ...context) => {
    return !(await permission(user, ...context));
  };
}

export { authorize };
