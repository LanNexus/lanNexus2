import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { resolveRequestSession } from '@/auth/request-session';
import { parseSessionCookie } from '@/auth/session';
import { db } from '@/db/client';
import { games } from '@/db/schema';
import { assertGameVisible } from '@/modules/games/games.access';
import { BadRequestError } from '@/shared/errors';
import { asyncHandler } from '@/shared/utils/async-handler';

export const gameArchiveAccess = asyncHandler(async (req, res, next) => {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(req.path);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    throw new BadRequestError('Invalid upload path');
  }
  // Match the static server's normalized path, including alternate upload URLs.
  const archivePath = path.posix.normalize(decodedPath.replaceAll('\\', '/'));
  if (!archivePath.toLowerCase().startsWith('/games/archives/')) {
    next();
    return;
  }

  res.setHeader('Cache-Control', 'no-store');
  const linkedGames = await db.select({ status: games.status }).from(games)
    .where(eq(sql`lower(${games.archive})`, `/uploads${archivePath}`.toLowerCase()));
  if (linkedGames.length > 0 && !linkedGames.some((game) => game.status === 'Published')) {
    if (req.headers.authorization !== undefined || parseSessionCookie(req.headers.cookie)) {
      const { user, session } = await resolveRequestSession(req.headers);
      assertGameVisible({ user, sessionKind: session.kind }, linkedGames[0]);
    } else {
      assertGameVisible({}, linkedGames[0]);
    }
  }
  next();
});
