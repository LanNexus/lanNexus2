import type { Request } from 'express';
import { db } from '../../db/client';
import { activities, games, events, playSessions, users } from '../../db/schema';
import { eq, and, gte, lte, sql, asc, desc } from 'drizzle-orm';
import crypto from 'node:crypto';
import { NotFoundError, BadRequestError } from '../../shared/errors';
import { ActivityResource } from './activities.resource';
import { parsePagination } from '../../shared/utils/pagination';
import { broadcast } from '../../ws';
import type {
  CreateActivityInput,
  UpdateActivityInput,
  ListActivitiesQuery,
} from './activities.validation';

export async function listActivities(req: Request) {
  const query = req.query as unknown as ListActivitiesQuery;
  const { page, perPage, offset } = parsePagination(query);

  const conditions = [];
  if (query.from) conditions.push(gte(activities.startTime, query.from));
  if (query.to) conditions.push(lte(activities.endTime, query.to));

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, countResult] = await Promise.all([
    db.select({
      id: activities.id,
      title: activities.title,
      description: activities.description,
      startTime: activities.startTime,
      endTime: activities.endTime,
      gameId: activities.gameId,
      eventId: activities.eventId,
      createdAt: activities.createdAt,
      updatedAt: activities.updatedAt,
      gameName: games.name,
      gameIcon: games.icon,
      gameHeroImage: games.heroImage,
    })
      .from(activities)
      .leftJoin(games, eq(activities.gameId, games.id))
      .where(whereClause)
      .orderBy(asc(activities.startTime))
      .limit(perPage)
      .offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(activities).where(whereClause),
  ]);

  const total = countResult[0]?.total ?? 0;

  return {
    items: ActivityResource.collection(rows),
    meta: {
      page,
      perPage,
      total: Number(total),
      totalPages: Math.ceil(Number(total) / perPage),
    },
  };
}

export async function getActivity(req: Request) {
  const id = String(req.params.id);
  const [row] = await db.select({
    id: activities.id,
    title: activities.title,
    description: activities.description,
    startTime: activities.startTime,
    endTime: activities.endTime,
    gameId: activities.gameId,
    eventId: activities.eventId,
    createdAt: activities.createdAt,
    updatedAt: activities.updatedAt,
    gameName: games.name,
    gameIcon: games.icon,
    gameHeroImage: games.heroImage,
  })
    .from(activities)
    .leftJoin(games, eq(activities.gameId, games.id))
    .where(eq(activities.id, id))
    .limit(1);
  if (!row) throw new NotFoundError('Activity not found');
  return ActivityResource.make(row);

}

export async function createActivity(req: Request) {
  const input = req.body as CreateActivityInput;
  const id = crypto.randomUUID();

  if (input.gameId) {
    const [game] = await db.select().from(games).where(eq(games.id, input.gameId)).limit(1);
    if (!game) throw new NotFoundError('Referenced game not found');
  }

  if (input.eventId) {
    const [event] = await db.select().from(events).where(eq(events.id, input.eventId)).limit(1);
    if (!event) throw new NotFoundError('Referenced event not found');
  }

  await db.insert(activities).values({
    id,
    title: input.title,
    description: input.description ?? null,
    startTime: input.startTime,
    endTime: input.endTime,
    gameId: input.gameId ?? null,
    eventId: input.eventId ?? null,
  });

  const [row] = await db.select({
    id: activities.id,
    title: activities.title,
    description: activities.description,
    startTime: activities.startTime,
    endTime: activities.endTime,
    gameId: activities.gameId,
    eventId: activities.eventId,
    createdAt: activities.createdAt,
    updatedAt: activities.updatedAt,
    gameName: games.name,
    gameIcon: games.icon,
    gameHeroImage: games.heroImage,
  })
    .from(activities)
    .leftJoin(games, eq(activities.gameId, games.id))
    .where(eq(activities.id, id))
    .limit(1);
  const resource = ActivityResource.make(row!);
  broadcast({ type: 'activity:created', payload: resource as never });
  return resource;
}

export async function updateActivity(req: Request) {
  const input = req.body as UpdateActivityInput;

  const id = String(req.params.id);
  const [existing] = await db.select().from(activities).where(eq(activities.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Activity not found');

  if (input.gameId) {
    const [game] = await db.select().from(games).where(eq(games.id, input.gameId)).limit(1);
    if (!game) throw new NotFoundError('Referenced game not found');
  }

  if (input.eventId) {
    const [event] = await db.select().from(events).where(eq(events.id, input.eventId)).limit(1);
    if (!event) throw new NotFoundError('Referenced event not found');
  }

  // Validate the effective time range using existing values for partial updates
  const effectiveStart = input.startTime ?? existing.startTime;
  const effectiveEnd = input.endTime ?? existing.endTime;
  if (effectiveEnd <= effectiveStart) {
    throw new BadRequestError('End time must be after start time');
  }

  await db.update(activities).set(input).where(eq(activities.id, id));

  const [row] = await db.select({
    id: activities.id,
    title: activities.title,
    description: activities.description,
    startTime: activities.startTime,
    endTime: activities.endTime,
    gameId: activities.gameId,
    eventId: activities.eventId,
    createdAt: activities.createdAt,
    updatedAt: activities.updatedAt,
    gameName: games.name,
    gameIcon: games.icon,
    gameHeroImage: games.heroImage,
  })
    .from(activities)
    .leftJoin(games, eq(activities.gameId, games.id))
    .where(eq(activities.id, id))
    .limit(1);
  const resource = ActivityResource.make(row!);
  broadcast({ type: 'activity:updated', payload: resource as never });
  return resource;
}

export async function deleteActivity(req: Request) {
  const id = String(req.params.id);
  const [existing] = await db.select().from(activities).where(eq(activities.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Activity not found');

  await db.delete(activities).where(eq(activities.id, id));
  broadcast({ type: 'activity:deleted', payload: { id } });
}

/** Dashboard: current activity or most played game + next activity + active games */
export async function getDashboard() {
  const now = new Date();

  // 1. Current activity (active now)
  const [currentActivity] = await db
    .select({
      id: activities.id,
      title: activities.title,
      description: activities.description,
      startTime: activities.startTime,
      endTime: activities.endTime,
      gameId: activities.gameId,
      eventId: activities.eventId,
      gameName: games.name,
      gameIcon: games.icon,
      gameLogo: games.logo,
      gameHeaderImage: games.headerImage,
      gameHeroImage: games.heroImage,
    })
    .from(activities)
    .leftJoin(games, eq(activities.gameId, games.id))
    .where(and(lte(activities.startTime, now), gte(activities.endTime, now)))
    .orderBy(desc(activities.startTime))
    .limit(1);

  // 2. Next upcoming activity
  const [nextActivity] = await db
    .select({
      id: activities.id,
      title: activities.title,
      description: activities.description,
      startTime: activities.startTime,
      endTime: activities.endTime,
      gameId: activities.gameId,
      eventId: activities.eventId,
      gameName: games.name,
      gameIcon: games.icon,
      gameLogo: games.logo,
      gameHeaderImage: games.headerImage,
      gameHeroImage: games.heroImage,
    })
    .from(activities)
    .leftJoin(games, eq(activities.gameId, games.id))
    .where(gte(activities.startTime, now))
    .orderBy(asc(activities.startTime))
    .limit(1);

  // 3. Active game sessions with player info
  const activeSessionRows = await db
    .select({
      gameId: playSessions.gameId,
      gameName: games.name,
      gameIcon: games.icon,
      gameLogo: games.logo,
      gameHeaderImage: games.headerImage,
      gameHeroImage: games.heroImage,
      userName: users.displayName,
      userEmail: users.email,
      userId: users.id,
      avatarOptions: users.avatarOptions,
    })
    .from(playSessions)
    .leftJoin(games, eq(playSessions.gameId, games.id))
    .innerJoin(users, eq(playSessions.userId, users.id))
    .where(sql`${playSessions.endedAt} IS NULL`)
    .orderBy(desc(playSessions.startedAt));

  // Group by game
  const gameMap = new Map<string, {
    gameId: string;
    gameName: string | null;
    gameIcon: string | null;
    gameLogo: string | null;
    gameHeaderImage: string | null;
    gameHeroImage: string | null;
    players: Array<{ userId: number; userName: string | null; userEmail: string | null; avatarOptions: unknown }>;
  }>();

  for (const row of activeSessionRows) {
    if (!gameMap.has(row.gameId)) {
      if (gameMap.size >= 6) continue;
      gameMap.set(row.gameId, {
        gameId: row.gameId,
        gameName: row.gameName,
        gameIcon: row.gameIcon,
        gameLogo: row.gameLogo,
        gameHeaderImage: row.gameHeaderImage,
        gameHeroImage: row.gameHeroImage,
        players: [],
      });
    }
    const entry = gameMap.get(row.gameId)!;
    if (!entry.players.some((p) => p.userId === row.userId)) {
      entry.players.push({
        userId: row.userId,
        userName: row.userName,
        userEmail: row.userEmail,
        avatarOptions: row.avatarOptions,
      });
    }
  }

  const activeGameRows = Array.from(gameMap.values()).sort((a, b) => b.players.length - a.players.length);

  // 4. If no current activity, find the most played active game for "Now" display
  const mostPlayedActive = activeGameRows[0] ?? null;

  // 5. Active players for NOW game (only if game is linked)
  const nowGameId = currentActivity?.gameId || (currentActivity ? null : mostPlayedActive?.gameId);
  const nowPlayers = nowGameId
    ? await db
        .select({
          userId: users.id,
          userName: users.displayName,
          userEmail: users.email,
          avatarOptions: users.avatarOptions,
        })
        .from(playSessions)
        .innerJoin(users, eq(playSessions.userId, users.id))
        .where(and(eq(playSessions.gameId, nowGameId), sql`${playSessions.endedAt} IS NULL`))
        .orderBy(desc(playSessions.startedAt))
        .limit(16)
    : [];

  // 6. Active players for NEXT activity's game
  const nextPlayers = nextActivity?.gameId
    ? await db
        .select({
          userId: users.id,
          userName: users.displayName,
          userEmail: users.email,
          avatarOptions: users.avatarOptions,
        })
        .from(playSessions)
        .innerJoin(users, eq(playSessions.userId, users.id))
        .where(and(eq(playSessions.gameId, nextActivity.gameId), sql`${playSessions.endedAt} IS NULL`))
        .orderBy(desc(playSessions.startedAt))
        .limit(16)
    : [];

  // 7. Upcoming activities (next 5)
  const upcomingActivityRows = await db
    .select({
      id: activities.id,
      title: activities.title,
      description: activities.description,
      startTime: activities.startTime,
      endTime: activities.endTime,
      gameId: activities.gameId,
      eventId: activities.eventId,
      gameName: games.name,
      gameIcon: games.icon,
      gameLogo: games.logo,
      gameHeaderImage: games.headerImage,
      gameHeroImage: games.heroImage,
    })
    .from(activities)
    .leftJoin(games, eq(activities.gameId, games.id))
    .where(gte(activities.startTime, now))
    .orderBy(asc(activities.startTime))
    .limit(5);

  return {
    now: currentActivity
      ? {
          type: 'activity',
          id: currentActivity.id,
          title: currentActivity.title,
          description: currentActivity.description,
          startTime: currentActivity.startTime,
          endTime: currentActivity.endTime,
          gameId: currentActivity.gameId,
          gameName: currentActivity.gameName,
          gameIcon: currentActivity.gameIcon,
          gameLogo: currentActivity.gameLogo,
          gameHeaderImage: currentActivity.gameHeaderImage,
          gameHeroImage: currentActivity.gameHeroImage,
          players: nowPlayers.map((p) => ({
            userId: p.userId,
            userName: p.userName,
            userEmail: p.userEmail,
            avatarOptions: p.avatarOptions as Record<string, unknown> | null,
          })),
        }
      : mostPlayedActive
        ? {
            type: 'game',
            gameId: mostPlayedActive.gameId,
            gameName: mostPlayedActive.gameName,
            gameIcon: mostPlayedActive.gameIcon,
            gameLogo: mostPlayedActive.gameLogo,
            gameHeaderImage: mostPlayedActive.gameHeaderImage,
            gameHeroImage: mostPlayedActive.gameHeroImage,
            playerCount: mostPlayedActive.players.length,
            players: nowPlayers.map((p) => ({
              userId: p.userId,
              userName: p.userName,
              userEmail: p.userEmail,
              avatarOptions: p.avatarOptions as Record<string, unknown> | null,
            })),
          }
        : null,
    next: nextActivity
      ? {
          id: nextActivity.id,
          title: nextActivity.title,
          description: nextActivity.description,
          startTime: nextActivity.startTime,
          endTime: nextActivity.endTime,
          gameId: nextActivity.gameId,
          gameName: nextActivity.gameName,
          gameIcon: nextActivity.gameIcon,
          gameLogo: nextActivity.gameLogo,
          gameHeaderImage: nextActivity.gameHeaderImage,
          gameHeroImage: nextActivity.gameHeroImage,
          players: nextPlayers.map((p) => ({
            userId: p.userId,
            userName: p.userName,
            userEmail: p.userEmail,
            avatarOptions: p.avatarOptions as Record<string, unknown> | null,
          })),
        }
      : null,
    activeGames: activeGameRows.map((g) => ({
      gameId: g.gameId,
      gameName: g.gameName ?? 'Unknown',
      gameIcon: g.gameIcon,
      gameLogo: g.gameLogo,
      gameHeaderImage: g.gameHeaderImage,
      gameHeroImage: g.gameHeroImage,
      playerCount: g.players.length,
      players: g.players.map((p) => ({
        userId: p.userId,
        userName: p.userName,
        userEmail: p.userEmail,
        avatarOptions: p.avatarOptions as Record<string, unknown> | null,
      })),
    })),
    upcomingActivities: upcomingActivityRows.map((e) => ({
      id: e.id,
      title: e.title,
      description: e.description,
      startTime: e.startTime,
      endTime: e.endTime,
      gameId: e.gameId,
      gameName: e.gameName,
      gameIcon: e.gameIcon,
      gameLogo: e.gameLogo,
      gameHeaderImage: e.gameHeaderImage,
      gameHeroImage: e.gameHeroImage,
    })),
    stats: await getStats(db, playSessions, games, users, now),
  };
}

async function getStats(db: any, playSessions: any, games: any, users: any, now: Date) {
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);

  /** Whole-second duration of a session, counting an open session up to now. */
  const durationSeconds = sql`COALESCE(${playSessions.endedAt}, CAST(strftime('%s','now') AS INTEGER)) - ${playSessions.startedAt}`;

  const [activePlayersResult] = await db
    .select({ count: sql<number>`count(distinct ${playSessions.userId})` })
    .from(playSessions)
    .where(sql`${playSessions.endedAt} IS NULL`);

  const [todaySessionsResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(playSessions)
    .where(gte(playSessions.startedAt, todayStart));

  const [todayHoursResult] = await db
    .select({
      totalSeconds: sql<number>`COALESCE(SUM(${durationSeconds}), 0)`,
    })
    .from(playSessions)
    .where(gte(playSessions.startedAt, todayStart));

  const topGameToday = await db
    .select({
      gameId: playSessions.gameId,
      gameName: games.name,
      gameIcon: games.icon,
      totalSeconds: sql<number>`SUM(${durationSeconds})`,
    })
    .from(playSessions)
    .leftJoin(games, eq(playSessions.gameId, games.id))
    .where(gte(playSessions.startedAt, todayStart))
    .groupBy(playSessions.gameId, games.name, games.icon)
    .orderBy(desc(sql`SUM(${durationSeconds})`))
    .limit(1);

  const [allTimeHoursResult] = await db
    .select({
      totalSeconds: sql<number>`COALESCE(SUM(${durationSeconds}), 0)`,
    })
    .from(playSessions);

  const [totalPlayersResult] = await db
    .select({ count: sql<number>`count(distinct ${playSessions.userId})` })
    .from(playSessions);

  const top = topGameToday[0] ?? null;

  return {
    activePlayers: Number(activePlayersResult?.count ?? 0),
    todaySessions: Number(todaySessionsResult?.count ?? 0),
    todayHours: Math.round((Number(todayHoursResult?.totalSeconds ?? 0)) / 3600 * 10) / 10,
    allTimeHours: Math.round((Number(allTimeHoursResult?.totalSeconds ?? 0)) / 3600 * 10) / 10,
    totalPlayers: Number(totalPlayersResult?.count ?? 0),
    topGameToday: top
      ? {
          gameId: top.gameId,
          gameName: top.gameName ?? 'Unknown',
          gameIcon: top.gameIcon,
          totalSeconds: Number(top.totalSeconds ?? 0),
        }
      : null,
  };
}
