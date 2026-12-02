import { createError, defineEventHandler, getHeader, getQuery, getRouterParam } from 'h3';
import { z } from 'zod';
import type { TicketOrder } from '#shared/ticket-orders';
import { requireCatalogAccess } from '../../../../utils/catalog';
import { identityDb } from '../../../../utils/identity';

const requestSchema = z.object({ eventId: z.string().uuid(), after: z.string().uuid().optional() }).strict();
const PAGE_SIZE = 100;
type ExportRow = Pick<TicketOrder, 'id' | 'createdAt'> & { username: string; displayName: string; tickets: string };

export default defineEventHandler((event) => {
  if (getHeader(event, 'origin')) throw createError({ statusCode: 403, statusMessage: 'Server credentials required' });
  requireCatalogAccess(event);
  const input = requestSchema.safeParse({ ...getQuery(event), eventId: getRouterParam(event, 'id') });
  if (!input.success) throw createError({ statusCode: 400, statusMessage: 'Invalid event or cursor' });
  const { eventId, after } = input.data;
  const rows = identityDb(event).query<ExportRow, [string, string, number]>(`
    SELECT o.id, o.createdAt, o.tickets, a.username, a.displayName
    FROM ticket_orders o JOIN accounts a ON a.id = o.accountId
    WHERE o.eventId = ? AND o.id > ?
    ORDER BY o.id LIMIT ?
  `).all(eventId, after ?? '', PAGE_SIZE + 1);
  const page = rows.slice(0, PAGE_SIZE);
  return {
    eventId,
    items: page.map(row => ({ ...row, tickets: JSON.parse(row.tickets) as TicketOrder['tickets'] })),
    nextCursor: rows.length > PAGE_SIZE ? page.at(-1)!.id : null,
  };
});
