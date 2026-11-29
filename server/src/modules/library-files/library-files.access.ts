import type { Request, RequestHandler } from 'express';
import { eq } from 'drizzle-orm';
import { libraryFiles } from '@/db/schema';
import { optionalAuthenticate } from '@/middleware/auth';
import { UnauthorizedError } from '@/shared/errors';
import { ROLES } from '@/shared/permissions';

export const optionalLibraryViewer: RequestHandler = (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  return optionalAuthenticate(req, res, error => next(error instanceof UnauthorizedError ? undefined : error));
};

export function libraryFileVisibilityCondition(viewer: Pick<Request, 'user'>) {
  return viewer.user?.role === ROLES.ADMIN ? undefined : eq(libraryFiles.notForDistribution, false);
}
