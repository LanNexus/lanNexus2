import type { Request } from 'express';
import { and, eq, isNull, lte } from 'drizzle-orm';
import { db } from '@/db/client';
import { games, playSessions, type PlaySession } from '@/db/schema';
import { ConflictError, ForbiddenError } from '@/shared/errors';
import { assertGameVisible } from '@/modules/games/games.access';
import { broadcast } from '@/ws';
import { PlaySessionResource } from '@/modules/play-sessions/play-sessions.resource';
import { confirmedSeconds, TRACKING_GRACE_MS } from '@/modules/play-sessions/play-sessions.duration';
import type { TrackingMessage } from '@/modules/play-sessions/play-sessions.validation';

type Viewer = Pick<Request, 'user' | 'sessionKind'>;

export function trackGameRun(viewer: Viewer, message: TrackingMessage, now = new Date()) {
  const user = viewer.user;
  if (!user) throw new ForbiddenError('Game tracking requires a signed-in player');
  const { runId, gameId } = message.payload;
  const stopping = message.type === 'tracking:stop';
  const result = db.transaction((tx) => {
    const existing = tx.select().from(playSessions).where(eq(playSessions.runId, runId)).get();
    if (existing && existing.userId !== user.id) throw new ForbiddenError('This run belongs to another player');
    if (existing && existing.gameId !== gameId) throw new ConflictError('This run belongs to another game');
    // Stops are terminal. Delayed heartbeats must never resurrect a stopped run.
    if (existing?.endedAt && existing.endReason !== 'timeout') {
      return { session: existing, started: false, changed: false };
    }
    if (stopping) {
      if (!existing) {
        const game = tx.select().from(games).where(eq(games.id, gameId)).get();
        assertGameVisible(viewer, game);
        // Keep a terminal record even if the run started and stopped offline.
        // A delayed start on an older connection cannot then recreate it.
        const session = tx.insert(playSessions).values({
          gameId, userId: user.id, runId, lastSeenAt: now, trackedSeconds: 0,
          startedAt: now, endedAt: now, endReason: 'stopped',
        }).returning().get()!;
        return { session, started: false, changed: true };
      }
      const session = tx.update(playSessions).set({
        endedAt: existing.endedAt ?? now,
        trackedSeconds: confirmedSeconds(existing, now),
        endReason: 'stopped',
      }).where(eq(playSessions.id, existing.id)).returning().get()!;
      return { session, started: false, changed: true };
    }
    const game = tx.select().from(games).where(eq(games.id, gameId)).get();
    assertGameVisible(viewer, game);
    if (existing) {
      const session = tx.update(playSessions).set({
        lastSeenAt: now,
        trackedSeconds: confirmedSeconds(existing, now),
        endedAt: null,
        endReason: null,
      }).where(eq(playSessions.id, existing.id)).returning().get()!;
      return { session, game, started: existing.endedAt !== null, changed: true };
    }
    const session = tx.insert(playSessions).values({
      gameId, userId: user.id, runId, lastSeenAt: now, trackedSeconds: 0, startedAt: now,
    }).returning().get()!;
    return { session, game, started: true, changed: true };
  });

  const { session } = result;
  if (result.changed) {
    if (stopping) {
      broadcastEnded(session);
    } else if (result.game) {
      const resource = PlaySessionResource.fromRow(
        session, result.game.name, result.game.icon, user.displayName || user.email || 'Player',
        user.email, user.avatarOptions,
      );
      broadcast({
        type: result.started ? 'session:started' : 'session:updated',
        payload: { gameId, session: resource },
      });
    }
  }
  return {
    type: 'tracking:ack' as const,
    payload: {
      runId, gameId, operation: message.type,
      sessionId: session.id,
      status: session.endedAt ? 'ended' as const : 'active' as const,
    },
  };
}

function broadcastEnded(session: PlaySession): void {
  broadcast({
    type: 'session:ended',
    payload: { gameId: session.gameId, sessionId: session.id, userId: session.userId },
  });
}

export function expireGameRuns(now = new Date()): void {
  const expired = db.update(playSessions).set({
    endedAt: playSessions.lastSeenAt,
    endReason: 'timeout',
  }).where(and(
    isNull(playSessions.endedAt),
    lte(playSessions.lastSeenAt, new Date(now.getTime() - TRACKING_GRACE_MS)),
  )).returning().all();
  for (const session of expired) broadcastEnded(session);
}
