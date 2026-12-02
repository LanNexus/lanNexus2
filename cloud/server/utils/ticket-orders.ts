import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MAX_TICKETS_PER_ORDER } from '#shared/ticket-orders';
import type { TicketOrder } from '#shared/ticket-orders';
import { browseEvent, type PublishedEvent } from './catalog';

export const ticketOrderSchema = z.object({
  eventId: z.string().uuid(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  tickets: z.object({
    index: z.number().int().min(0).max(19),
    quantity: z.number().int().min(1).max(MAX_TICKETS_PER_ORDER),
  }).strict().array().min(1).max(20),
}).strict().refine(({ tickets }) =>
  new Set(tickets.map(ticket => ticket.index)).size === tickets.length &&
  tickets.reduce((total, ticket) => total + ticket.quantity, 0) <= MAX_TICKETS_PER_ORDER,
);

export function publishedTicketOffer(event: PublishedEvent) {
  const { id, name, startDate, endDate, venue } = event;
  if (!id || !name || name.length > 255 || !endDate || Date.parse(endDate) <= Date.now()) return;
  const { ticketTypes } = browseEvent(event);
  if (!ticketTypes?.length) return;
  const revision = createHash('sha256')
    .update(JSON.stringify([id, name, startDate, endDate, venue, ticketTypes]))
    .digest('hex');
  return { eventId: id, revision, ticketTypes };
}

export type TicketOrderRow = Omit<TicketOrder, 'tickets'> & { tickets: string };

export function serializeTicketOrder(row: TicketOrderRow): TicketOrder {
  return { ...row, tickets: JSON.parse(row.tickets) };
}
