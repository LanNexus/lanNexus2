import { createError, defineEventHandler, getHeader, setHeader, setResponseStatus } from 'h3';
import type { TicketOrderResult } from '#shared/ticket-orders';
import { browseCatalogPath, readCatalog } from '../../utils/catalog';
import { identityBody, identityDb } from '../../utils/identity';
import { requireCloudSession } from '../../utils/identity-session';
import { publishedTicketOffer, serializeTicketOrder, ticketOrderSchema, type TicketOrderRow } from '../../utils/ticket-orders';

export default defineEventHandler(async (event): Promise<TicketOrderResult> => {
  setHeader(event, 'Cache-Control', 'no-store');
  const site = getHeader(event, 'sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') {
    throw createError({ statusCode: 403, statusMessage: 'Cross-origin reservation request rejected' });
  }
  const db = identityDb(event);
  requireCloudSession(event, db);
  const input = await identityBody(event, ticketOrderSchema);
  const findOrder = db.query<TicketOrderRow, [string, string]>(`
    SELECT id, eventId, eventName, eventStartDate, createdAt, tickets
    FROM ticket_orders WHERE accountId = ? AND eventId = ?
  `);
  const current = findOrder.get(requireCloudSession(event, db).id, input.eventId);
  if (current) return { order: serializeTicketOrder(current), created: false };

  const filename = browseCatalogPath(event);
  if (!filename) throw createError({ statusCode: 404, statusMessage: 'Ticket reservations are unavailable' });
  const catalog = await readCatalog(filename);
  const published = catalog?.version === 2 ? catalog.events.find(entry => entry.id === input.eventId) : undefined;

  const result = db.transaction((): TicketOrderResult => {
    const account = requireCloudSession(event, db);
    const existing = findOrder.get(account.id, input.eventId);
    if (existing) return { order: serializeTicketOrder(existing), created: false };

    const offer = published && publishedTicketOffer(published);
    if (!published || !offer) throw createError({ statusCode: 409, statusMessage: 'This event is no longer accepting reservations' });
    if (offer.revision !== input.revision) {
      throw createError({ statusCode: 409, statusMessage: 'Ticket details changed. Refresh the Events page and try again.' });
    }
    const tickets = input.tickets.map(({ index, quantity }) => {
      const ticket = offer.ticketTypes[index];
      if (!ticket) throw createError({ statusCode: 400, statusMessage: 'Invalid ticket selection' });
      return { ...ticket, quantity };
    });
    const order = {
      id: crypto.randomUUID(),
      eventId: input.eventId,
      eventName: published.name,
      eventStartDate: published.startDate ?? null,
      createdAt: new Date().toISOString(),
      tickets,
    };
    db.run(`
      INSERT INTO ticket_orders (id, accountId, eventId, eventName, eventStartDate, createdAt, tickets)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [order.id, account.id, order.eventId, order.eventName, order.eventStartDate, order.createdAt, JSON.stringify(tickets)]);
    return { order, created: true };
  }).immediate();
  if (result.created) setResponseStatus(event, 201);
  return result;
});
