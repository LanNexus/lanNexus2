import type { Request } from 'express';
import { db } from '../../db/client';
import { games, playSessions, users } from '../../db/schema';
import { eq, and, sql, desc } from 'drizzle-orm';
import { NotFoundError, ConflictError, ForbiddenError } from '../../shared/errors';
import { PlaySessionResource } from './play-sessions.resource';
import { parsePagination } from '../../shared/utils/pagination';
import { broadcast } from '../../ws';
import type { ListSessionsQuery, ListGameSessionsQuery } from './play-sessions.validation';
import { assertGameVisible } from '@/modules/games/games.access';
import { confirmedSeconds, durationSeconds } from '@/modules/play-sessions/play-sessions.duration';

/** Start playing a game — create a new play session */
export async function startSession(req: Request) {
  const gameId = req.params.gameId as string;
  const user = req.user!;

  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  assertGameVisible(req, game);

  // Check for existing active session
  const [existing] = await db
    .select()
    .from(playSessions)
    .where(and(eq(playSessions.gameId, gameId), eq(playSessions.userId, user.id), sql`${playSessions.endedAt} IS NULL`))
    .limit(1);
  if (existing) throw new ConflictError('You are already playing this game');

  const [newSession] = await db.insert(playSessions).values({ gameId, userId: user.id }).returning();
  if (!newSession) throw new NotFoundError('Session not found after insert');

  const resource = PlaySessionResource.fromRow(newSession, game.name, game.icon ?? null, user.displayName || user.email || 'Player', user.email, user.avatarOptions as Record<string, unknown> | null);
  broadcast({ type: 'session:started', payload: { gameId, session: resource } });
  return resource;
}

/** Stop playing — end an active session */
export async function endSession(req: Request) {
  const gameId = req.params.gameId as string;
  const sessionId = Number(req.params.id);
  const user = req.user!;

  const [session] = await db.select().from(playSessions).where(eq(playSessions.id, sessionId)).limit(1);
  if (!session) throw new NotFoundError('Session not found');
  if (session.gameId !== gameId) throw new NotFoundError('Session does not belong to this game');
  if (session.userId !== user.id && user.role !== 'admin') throw new ForbiddenError('You can only end your own sessions');
  if (session.endedAt) throw new ConflictError('Session has already ended');

  const now = new Date();
  const [ended] = await db.update(playSessions).set({
    endedAt: now,
    ...(session.runId ? { endReason: 'stopped' as const, trackedSeconds: confirmedSeconds(session, now) } : {}),
  }).where(eq(playSessions.id, sessionId)).returning();
  if (!ended) throw new NotFoundError('Session not found');

  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  const [sessionUser] = await db
    .select({ displayName: users.displayName, email: users.email, avatarOptions: users.avatarOptions })
    .from(users)
    .where(eq(users.id, session.userId))
    .limit(1);

  const resource = PlaySessionResource.fromRow(
    ended,
    game?.name ?? 'Unknown',
    game?.icon ?? null,
    sessionUser?.displayName || sessionUser?.email || 'Unknown',
    sessionUser?.email ?? null,
    sessionUser?.avatarOptions as Record<string, unknown> | null,
  );
  broadcast({ type: 'session:ended', payload: { gameId, sessionId, userId: session.userId } });
  return resource;
}

/** List sessions for a specific game */
export async function listGameSessions(req: Request) {
  const gameId = req.params.gameId as string;
  const query = req.query as unknown as ListGameSessionsQuery;

  const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  assertGameVisible(req, game);

  const conditions = [eq(playSessions.gameId, gameId)];
  if (query.active) {
    conditions.push(sql`${playSessions.endedAt} IS NULL`);
  }

  const rows = await db
    .select({
      id: playSessions.id,
      gameId: playSessions.gameId,
      userId: playSessions.userId,
      startedAt: playSessions.startedAt,
      endedAt: playSessions.endedAt,
      trackedSeconds: playSessions.trackedSeconds,
      userName: users.displayName,
      userEmail: users.email,
      avatarOptions: users.avatarOptions,
    })
    .from(playSessions)
    .leftJoin(users, eq(playSessions.userId, users.id))
    .where(and(...conditions))
    .orderBy(desc(playSessions.startedAt));

  return rows.map((row) => PlaySessionResource.fromRow(row, game.name, game.icon ?? null, row.userName ?? row.userEmail ?? 'Unknown', row.userEmail, row.avatarOptions as Record<string, unknown> | null));
}

/** List all sessions across all games */
export async function listAllSessions(req: Request) {
  const query = req.query as unknown as ListSessionsQuery;
  return querySessions(query);
}

export async function querySessions(query: ListSessionsQuery) {
  const { page, perPage, offset } = parsePagination(query);

  const conditions = [];
  if (query.mode === 'active') {
    conditions.push(sql`${playSessions.endedAt} IS NULL`);
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, countResult] = await Promise.all([
    db
      .select({
        id: playSessions.id,
        gameId: playSessions.gameId,
        userId: playSessions.userId,
        startedAt: playSessions.startedAt,
        endedAt: playSessions.endedAt,
        trackedSeconds: playSessions.trackedSeconds,
        gameName: games.name,
        gameIcon: games.icon,
        userName: users.displayName,
        userEmail: users.email,
        avatarOptions: users.avatarOptions,
      })
      .from(playSessions)
      .leftJoin(games, eq(playSessions.gameId, games.id))
      .leftJoin(users, eq(playSessions.userId, users.id))
      .where(whereClause)
      .orderBy(desc(playSessions.startedAt))
      .limit(perPage)
      .offset(offset),
    db
      .select({ total: sql<number>`count(*)` })
      .from(playSessions)
      .where(whereClause),
  ]);

  const total = countResult[0]?.total ?? 0;

  return {
    items: rows.map((row) => PlaySessionResource.fromRow(row, row.gameName ?? 'Unknown', row.gameIcon ?? null, row.userName ?? row.userEmail ?? 'Unknown', row.userEmail, row.avatarOptions as Record<string, unknown> | null)),
    meta: {
      page,
      perPage,
      total: Number(total),
      totalPages: Math.ceil(Number(total) / perPage),
    },
  };
}

/** Get aggregate stats for the sessions page */
export async function getSessionStats() {
  // Active sessions count
  const [activeResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(playSessions)
    .where(sql`${playSessions.endedAt} IS NULL`);

  // Total sessions count
  const [totalResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(playSessions);

  // Unique games played
  const [uniqueGamesResult] = await db
    .select({ count: sql<number>`count(distinct ${playSessions.gameId})` })
    .from(playSessions);

  // Total hours played (ended sessions + active sessions counted up to now)
  const [hoursResult] = await db
    .select({
      totalSeconds: sql<number>`COALESCE(SUM(${durationSeconds}), 0)`,
    })
    .from(playSessions);

  // Top 5 most played games by total duration (active sessions counted up to now)
  const topGames = await db
    .select({
      gameId: playSessions.gameId,
      gameName: games.name,
      totalSeconds: sql<number>`SUM(${durationSeconds})`,
      sessionCount: sql<number>`count(*)`,
    })
    .from(playSessions)
    .leftJoin(games, eq(playSessions.gameId, games.id))
    .groupBy(playSessions.gameId, games.name)
    .orderBy(desc(sql`SUM(${durationSeconds})`))
    .limit(5);

  return {
    activeSessions: Number(activeResult?.count ?? 0),
    totalSessions: Number(totalResult?.count ?? 0),
    uniqueGames: Number(uniqueGamesResult?.count ?? 0),
    totalHours: Math.round((Number(hoursResult?.totalSeconds ?? 0)) / 3600 * 10) / 10,
    topGames: topGames.map((g) => ({
      gameId: g.gameId,
      gameName: g.gameName ?? 'Unknown',
      totalSeconds: Number(g.totalSeconds ?? 0),
      sessionCount: Number(g.sessionCount ?? 0),
    })),
  };
}
