import type { Request } from 'express';
import { db } from '../../db/client';
import { events, activities, games } from '../../db/schema';
import { eq, sql, desc } from 'drizzle-orm';
import crypto from 'node:crypto';
import { NotFoundError, BadRequestError } from '../../shared/errors';
import { EventResource } from './events.resource';
import { parsePagination } from '../../shared/utils/pagination';
import { broadcast } from '../../ws';
import { removeEventLogo, saveEventLogo } from '@/modules/events/events.logo';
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
  const logoUrl = req.file ? await saveEventLogo(req.file) : null;
  let row;
  try {
    row = db.insert(events).values({
      id: crypto.randomUUID(),
      name: input.name,
      description: req.file && input.description === '' ? null : input.description ?? null,
      venue: input.venue ?? null,
      prices: input.ticketTypes === undefined ? input.prices ?? null : null,
      ticketTypes: input.ticketTypes,
      logoUrl,
      startDate: new Date(input.startDate),
      endDate: new Date(input.endDate),
    }).returning().get()!;
  } catch (error) {
    await removeEventLogo(logoUrl);
    throw error;
  }

  const resource = EventResource.make({ ...row, activityCount: 0 });
  broadcast({ type: 'event:created', payload: resource as never });
  return resource;
}

export async function updateEvent(req: Request) {
  const input = req.body as UpdateEventInput;

  const id = String(req.params.id);
  const where = eq(events.id, id);
  const uploadedLogo = req.file ? await saveEventLogo(req.file) : null;
  const { startDate, endDate, description, name } = input;
  const changes = {
    name,
    logoUrl: uploadedLogo ?? input.logoUrl,
    description: req.file && description === '' ? null : description,
    venue: input.venue,
    prices: input.ticketTypes === undefined ? input.prices : null,
    ticketTypes: input.ticketTypes,
    startDate: startDate === undefined ? undefined : new Date(startDate),
    endDate: endDate === undefined ? undefined : new Date(endDate),
  };

  let result;
  try {
    result = db.transaction((tx) => {
      const existing = tx.select().from(events).where(where).get();
      if (!existing) throw new NotFoundError('Event not found');
      if ((changes.endDate ?? existing.endDate) < (changes.startDate ?? existing.startDate)) {
        throw new BadRequestError('End date must be on or after start date');
      }
      const row = tx.update(events).set(changes).where(where).returning().get()!;
      const count = tx.select({ count: sql<number>`count(*)` })
        .from(activities).where(eq(activities.eventId, id)).get();
      return {
        resource: EventResource.make({ ...row, activityCount: Number(count?.count ?? 0) }),
        obsoleteLogo: existing.logoUrl !== row.logoUrl ? existing.logoUrl : null,
      };
    }, { behavior: 'immediate' });
  } catch (error) {
    await removeEventLogo(uploadedLogo);
    throw error;
  }

  broadcast({ type: 'event:updated', payload: result.resource as never });
  await removeEventLogo(result.obsoleteLogo);
  return result.resource;
}

export async function deleteEvent(req: Request) {
  const id = String(req.params.id);
  const deleted = db.delete(events).where(eq(events.id, id)).returning({ logoUrl: events.logoUrl }).get();
  if (!deleted) throw new NotFoundError('Event not found');
  broadcast({ type: 'event:deleted', payload: { id } });
  await removeEventLogo(deleted.logoUrl);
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
