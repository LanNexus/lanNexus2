import { defineEventHandler, setHeader } from 'h3';
import { identityDb } from '../../utils/identity';
import { requireCloudSession } from '../../utils/identity-session';
import { serializeTicketOrder, type TicketOrderRow } from '../../utils/ticket-orders';

export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'no-store');
  const db = identityDb(event);
  const account = requireCloudSession(event, db);
  const rows = db.query<TicketOrderRow, [string]>(`
    SELECT id, eventId, eventName, eventStartDate, createdAt, tickets
    FROM ticket_orders WHERE accountId = ? ORDER BY createdAt DESC, id DESC
  `).all(account.id);
  return { items: rows.map(serializeTicketOrder) };
});
