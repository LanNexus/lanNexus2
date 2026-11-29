import type { Request } from 'express';
import { db } from '../../db/client';
import { eventMembers, events, users } from '../../db/schema';
import { eq, and, desc, or } from 'drizzle-orm';
import { like } from '../../shared/utils/like';
import { NotFoundError, ConflictError } from '../../shared/errors';
import { isUniqueConstraintError } from '../../db/errors';
import { EventMemberResource } from './event-members.resource';
import type { AddMemberInput } from './event-members.validation';
import { eventPricing } from '@/modules/events/events.pricing';

export async function listMembers(req: Request) {
  const eventId = String(req.params.eventId);
  const [event] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!event) throw new NotFoundError('Event not found');

  const members = await db
    .select({
      id: eventMembers.id,
      userId: eventMembers.userId,
      createdAt: eventMembers.createdAt,
      displayName: users.displayName,
      email: users.email,
      role: users.role,
      avatarOptions: users.avatarOptions,
    })
    .from(eventMembers)
    .innerJoin(users, eq(eventMembers.userId, users.id))
    .where(eq(eventMembers.eventId, eventId))
    .orderBy(users.displayName);

  return EventMemberResource.collection(members);
}

export async function addMember(req: Request) {
  const eventId = String(req.params.eventId);
  const input = req.body as AddMemberInput;

  const [event] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!event) throw new NotFoundError('Event not found');

  const [user] = await db.select().from(users).where(eq(users.id, input.userId)).limit(1);
  if (!user) throw new NotFoundError('User not found');

  const [existing] = await db.select().from(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, input.userId)))
    .limit(1);
  if (existing) throw new ConflictError('User is already a member of this event');

  try {
    const [row] = await db.insert(eventMembers).values({ eventId, userId: input.userId }).returning({
      id: eventMembers.id,
      createdAt: eventMembers.createdAt,
    });

    return EventMemberResource.make({
      id: row!.id,
      userId: input.userId,
      createdAt: row!.createdAt.toISOString(),
      displayName: user.displayName,
      email: user.email,
      role: user.role,
      avatarOptions: user.avatarOptions,
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new ConflictError('User is already a member of this event');
    }
    throw err;
  }
}

export async function removeMember(req: Request) {
  const eventId = String(req.params.eventId);
  const userId = Number(req.params.userId);

  const [event] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!event) throw new NotFoundError('Event not found');

  const [existing] = await db.select().from(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)))
    .limit(1);
  if (!existing) throw new NotFoundError('User is not a member of this event');

  await db.delete(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)));
}

export async function joinEvent(req: Request) {
  const eventId = String(req.params.eventId);
  const userId = req.user!.id;

  const [event] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!event) throw new NotFoundError('Event not found');

  const [existing] = await db.select().from(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)))
    .limit(1);
  if (existing) throw new ConflictError('You are already attending this event');

  await db.insert(eventMembers).values({ eventId, userId });

  return { joined: true };
}

export async function leaveEvent(req: Request) {
  const eventId = String(req.params.eventId);
  const userId = req.user!.id;

  await db.delete(eventMembers)
    .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)));
}

export async function listMyEvents(req: Request) {
  const userId = req.user!.id;

  const rows = await db
    .select({
      id: events.id,
      name: events.name,
      description: events.description,
      venue: events.venue,
      prices: events.prices,
      ticketTypes: events.ticketTypes,
      logoUrl: events.logoUrl,
      startDate: events.startDate,
      endDate: events.endDate,
      createdAt: events.createdAt,
      updatedAt: events.updatedAt,
    })
    .from(eventMembers)
    .innerJoin(events, eq(eventMembers.eventId, events.id))
    .where(eq(eventMembers.userId, userId))
    .orderBy(desc(events.startDate));

  return rows.map(row => ({ ...row, ...eventPricing(row.prices, row.ticketTypes) }));
}

export async function searchUsers(req: Request) {
  const eventId = String(req.params.eventId);
  const query = (req.query.q as string || '').trim();

  const [event] = await db.select().from(events).where(eq(events.id, eventId)).limit(1);
  if (!event) throw new NotFoundError('Event not found');

  const rows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      role: users.role,
      avatarOptions: users.avatarOptions,
    })
    .from(users)
    .where(
      query
        ? or(like(users.email, query), like(users.displayName, query))
        : undefined,
    )
    .orderBy(users.displayName)
    .limit(20);

  const memberIds = await db
    .select({ userId: eventMembers.userId })
    .from(eventMembers)
    .where(eq(eventMembers.eventId, eventId));

  const excludeSet = new Set(memberIds.map((m) => m.userId));
  const filtered = rows.filter((r) => !excludeSet.has(r.id));

  return filtered;
}
