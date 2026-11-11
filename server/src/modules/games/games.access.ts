import type { Request } from 'express';
import { eq } from 'drizzle-orm';
import { games } from '@/db/schema';
import { NotFoundError } from '@/shared/errors';

type GameViewer = Pick<Request, 'user' | 'sessionKind'>;

export function canViewUnpublishedGames(viewer: GameViewer): boolean {
  return viewer.user?.role === 'admin' && viewer.sessionKind === 'web';
}

export function gameVisibilityCondition(viewer: GameViewer) {
  return canViewUnpublishedGames(viewer) ? undefined : eq(games.status, 'Published');
}

export function assertGameVisible(
  viewer: GameViewer,
  game: { status: string } | undefined,
): asserts game is { status: string } {
  if (!game || (game.status !== 'Published' && !canViewUnpublishedGames(viewer))) {
    throw new NotFoundError('Game not found');
  }
}
