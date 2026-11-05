import type { Request } from 'express';
import { db } from '../../db/client';
import { events, activities, games } from '../../db/schema';
import { eq, sql, desc } from 'drizzle-orm';
import crypto from 'node:crypto';
import { NotFoundError, BadRequestError } from '../../shared/errors';
import { EventResource } from './events.resource';
import { parsePagination } from '../../shared/utils/pagination';
import { broadcast } from '../../ws';
import type {
  CreateEventInput,
  UpdateEventInput,
  ListEventsQuery,
} from './events.validation';

export async function listEvents(req: Request) {
  const query = req.query as unknown as ListEventsQuery;
  const { page, perPage, offset } = parsePagination(query);

  const [rows, countResult] = await Promise.all([
    db.select()
      .from(events)
      .orderBy(desc(events.startDate))
      .limit(perPage)
      .offset(offset),
    db.select({ total: sql<number>`count(*)` }).from(events),
  ]);

  const total = countResult[0]?.total ?? 0;

  // Get activity counts for each event
  const eventIds = rows.map((e) => e.id);
  const activityCounts = eventIds.length > 0
    ? await db
        .select({
          eventId: activities.eventId,
          count: sql<number>`count(*)`,
        })
        .from(activities)
        .where(sql`${activities.eventId} IN ${eventIds}`)
        .groupBy(activities.eventId)
    : [];

  const countMap = new Map<string, number>();
  for (const row of activityCounts) {
    if (row.eventId) countMap.set(row.eventId, Number(row.count));
  }

  return {
    items: EventResource.collection(rows.map((r) => ({ ...r, activityCount: countMap.get(r.id) ?? 0 }))),
    meta: {
      page,
      perPage,
      total: Number(total),
      totalPages: Math.ceil(Number(total) / perPage),
    },
  };
}

export async function getEvent(req: Request) {
  const id = String(req.params.id);
  const [row] = await db.select().from(events).where(eq(events.id, id)).limit(1);
  if (!row) throw new NotFoundError('Event not found');

  const [activityCountResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(activities)
    .where(eq(activities.eventId, id));

  return EventResource.make({ ...row, activityCount: Number(activityCountResult?.count ?? 0) });
}

export async function createEvent(req: Request) {
  const input = req.body as CreateEventInput;
  const id = crypto.randomUUID();

  await db.insert(events).values({
    id,
    name: input.name,
    description: input.description ?? null,
    startDate: new Date(input.startDate),
    endDate: new Date(input.endDate),
  });

  const [row] = await db.select().from(events).where(eq(events.id, id)).limit(1);
  const resource = EventResource.make({ ...row!, activityCount: 0 });
  broadcast({ type: 'event:created', payload: resource as never });
  return resource;
}

export async function updateEvent(req: Request) {
  const input = req.body as UpdateEventInput;

  const id = String(req.params.id);
  const [existing] = await db.select().from(events).where(eq(events.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Event not found');

  if (input.startDate || input.endDate) {
    const effectiveStart = input.startDate ? new Date(input.startDate) : existing.startDate;
    const effectiveEnd = input.endDate ? new Date(input.endDate) : existing.endDate;
    if (effectiveEnd < effectiveStart) {
      throw new BadRequestError('End date must be on or after start date');
    }
  }

  const updateValues: Record<string, unknown> = { ...input };
  if (input.startDate) updateValues.startDate = new Date(input.startDate);
  if (input.endDate) updateValues.endDate = new Date(input.endDate);

  await db.update(events).set(updateValues).where(eq(events.id, id));

  const [row] = await db.select().from(events).where(eq(events.id, id)).limit(1);
  const [activityCountResult] = await db
    .select({ count: sql<number>`count(*)` })
    .from(activities)
    .where(eq(activities.eventId, id));

  const resource = EventResource.make({ ...row!, activityCount: Number(activityCountResult?.count ?? 0) });
  broadcast({ type: 'event:updated', payload: resource as never });
  return resource;
}

export async function deleteEvent(req: Request) {
  const id = String(req.params.id);
  const [existing] = await db.select().from(events).where(eq(events.id, id)).limit(1);
  if (!existing) throw new NotFoundError('Event not found');

  await db.delete(events).where(eq(events.id, id));
  broadcast({ type: 'event:deleted', payload: { id } });
}

/** Get all activities for an event */
export async function getEventActivities(req: Request) {
  const id = String(req.params.id);
  const [event] = await db.select().from(events).where(eq(events.id, id)).limit(1);
  if (!event) throw new NotFoundError('Event not found');

  const activityRows = await db
    .select({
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
    .where(eq(activities.eventId, id))
    .orderBy(activities.startTime);

  return activityRows;
}
