import { openIdentityDb } from '../server/utils/identity-db';

const [eventId, ...extra] = Bun.argv.slice(2);
const path = Bun.env.NUXT_IDENTITY_PATH;
if (!path || extra.length || (eventId && !/^[0-9a-f-]{36}$/i.test(eventId))) {
  console.error('Set NUXT_IDENTITY_PATH and run: bun scripts/ticket-orders.ts [event-id]');
  process.exit(1);
}

const db = openIdentityDb(path);
try {
  const rows = db.query<{ tickets: string }, [string] | []>(`
    SELECT o.id, o.eventId, o.eventName, o.eventStartDate, o.createdAt, o.tickets, a.username, a.displayName
    FROM ticket_orders o JOIN accounts a ON a.id = o.accountId
    ${eventId ? 'WHERE o.eventId = ?' : ''}
    ORDER BY o.createdAt DESC, o.id DESC
  `).all(...(eventId ? [eventId] as [string] : []));
  console.log(JSON.stringify(rows.map(row => ({ ...row, tickets: JSON.parse(row.tickets) })), null, 2));
} finally {
  db.close();
}
