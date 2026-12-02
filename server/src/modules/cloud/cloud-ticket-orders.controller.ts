import type { Request, Response } from 'express';
import { SQLiteError } from 'bun:sqlite';
import { count, desc, eq } from 'drizzle-orm';
import { db } from '@/db/client';
import { cloudTicketOrders, cloudTicketSync, events } from '@/db/schema';
import { readCloudSettings } from '@/modules/cloud/cloud.connection';
import {
  CLOUD_EVENT_ORDER_LIMIT, CLOUD_ORDER_PAGE_SIZE, cloudTicketOrdersPage, type CloudTicketOrder,
} from '@/modules/cloud/cloud-ticket-orders.validation';
import type { ListEventsQuery } from '@/modules/events/events.validation';
import { readJsonWithLimit } from '@/modules/repos/importer/remote-fetch';
import { BadGatewayError, BadRequestError, ConflictError, ForbiddenError, NotFoundError, ServiceUnavailableError } from '@/shared/errors';
import { buildMeta, parsePagination } from '@/shared/utils/pagination';

const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_SYNC_BYTES = 16 * 1024 * 1024;
const activeSyncs = new Set<string>();

function requireTicketStaff(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.sessionKind !== 'web') throw new ForbiddenError('A web staff session is required');
  const eventId = String(req.params.id);
  if (!db.select({ id: events.id }).from(events).where(eq(events.id, eventId)).get()) {
    throw new NotFoundError('Event not found');
  }
  return eventId;
}

function withTicketStorage<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof SQLiteError && /^no such table: (?:main\.)?cloud_ticket_(?:sync|orders)$/.test(error.message)) {
      throw new ServiceUnavailableError('Restart the LAN server to apply the ticket orders database migration.');
    }
    throw error;
  }
}

async function pullOrders(origin: string, token: string, eventId: string) {
  const url = new URL(`/api/v1/events/${encodeURIComponent(eventId)}/ticket-orders`, origin);
  const signal = AbortSignal.timeout(25_000);
  const orders: CloudTicketOrder[] = [];
  let after: string | null = null;
  let bytes = 0;
  do {
    if (after) url.searchParams.set('after', after);
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, redirect: 'error', signal,
    }).catch(() => null);
    if (!response?.ok) {
      await response?.body?.cancel().catch(() => undefined);
      if (response?.status === 401 || response?.status === 403) {
        throw new BadGatewayError('Cloud rejected the connection token. Check Admin > Cloud.');
      }
      throw new BadGatewayError('Could not read ticket orders from Cloud. Check the connection and Cloud version.');
    }
    const data = await readJsonWithLimit(response, MAX_PAGE_BYTES).catch(() => null);
    const page = cloudTicketOrdersPage.safeParse(data);
    if (!page.success || page.data.eventId !== eventId) {
      throw new BadGatewayError('Cloud returned an invalid ticket orders page');
    }
    const { items, nextCursor } = page.data;
    for (const order of items) {
      if (after !== null && order.id <= after) throw new BadGatewayError('Cloud returned unordered or duplicate ticket orders');
      after = order.id;
    }
    if (nextCursor && (items.length !== CLOUD_ORDER_PAGE_SIZE || nextCursor !== after)) {
      throw new BadGatewayError('Cloud returned an invalid ticket orders cursor');
    }
    bytes += Buffer.byteLength(JSON.stringify(items));
    if (bytes > MAX_SYNC_BYTES || orders.length + items.length > CLOUD_EVENT_ORDER_LIMIT) {
      throw new BadGatewayError('Cloud ticket orders exceed the event sync limit');
    }
    orders.push(...items);
    after = nextCursor;
  } while (after);
  return orders;
}

export async function listCloudTicketOrders(req: Request, res: Response) {
  const eventId = requireTicketStaff(req, res);
  const { page, perPage, offset } = parsePagination(req.query as unknown as ListEventsQuery);
  return withTicketStorage(() => db.transaction((tx) => {
    const { url, token } = readCloudSettings(tx);
    const configured = Boolean(url && token);
    const match = eq(cloudTicketSync.eventId, eventId);
    const sync = tx.select().from(cloudTicketSync).where(match).get();
    if (!sync || sync.origin !== url) {
      return { configured, syncedAt: null, items: [], meta: buildMeta(0, page, perPage) };
    }
    const orders = eq(cloudTicketOrders.eventId, eventId);
    const { total } = tx.select({ total: count() }).from(cloudTicketOrders).where(orders).get()!;
    const items = tx.select({
      id: cloudTicketOrders.id, username: cloudTicketOrders.username, displayName: cloudTicketOrders.displayName,
      createdAt: cloudTicketOrders.createdAt, tickets: cloudTicketOrders.tickets,
    }).from(cloudTicketOrders).where(orders)
      .orderBy(desc(cloudTicketOrders.createdAt), desc(cloudTicketOrders.id)).limit(perPage).offset(offset).all();
    return { configured, syncedAt: sync.syncedAt.toISOString(), items, meta: buildMeta(total, page, perPage) };
  }));
}

export async function syncCloudTicketOrders(req: Request, res: Response) {
  const eventId = requireTicketStaff(req, res);
  if (!req.is('application/json')) throw new BadRequestError('Send a JSON request to sync ticket orders');
  const { url, token } = readCloudSettings();
  if (!url || !token) throw new BadRequestError('Configure the Cloud connection in Admin > Cloud first');
  if (activeSyncs.has(eventId)) throw new ConflictError('This event is already syncing');
  if (activeSyncs.size >= 2) throw new ServiceUnavailableError('Cloud ticket sync is busy. Try again shortly.');
  activeSyncs.add(eventId);
  try {
    const orders = await pullOrders(url, token, eventId);
    const syncedAt = new Date();
    withTicketStorage(() => db.transaction((tx) => {
      const current = readCloudSettings(tx);
      if (current.url !== url || current.token !== token) throw new ConflictError('The Cloud connection changed during sync');
      if (!tx.select({ id: events.id }).from(events).where(eq(events.id, eventId)).get()) {
        throw new NotFoundError('Event not found');
      }
      const state = { origin: url, syncedAt };
      tx.insert(cloudTicketSync).values({ eventId, ...state })
        .onConflictDoUpdate({ target: cloudTicketSync.eventId, set: state }).run();
      tx.delete(cloudTicketOrders).where(eq(cloudTicketOrders.eventId, eventId)).run();
      for (let offset = 0; offset < orders.length; offset += CLOUD_ORDER_PAGE_SIZE) {
        tx.insert(cloudTicketOrders)
          .values(orders.slice(offset, offset + CLOUD_ORDER_PAGE_SIZE).map(order => ({ ...order, eventId }))).run();
      }
    }, { behavior: 'immediate' }));
    res.status(200);
    return { syncedAt: syncedAt.toISOString(), total: orders.length };
  } finally {
    activeSyncs.delete(eventId);
  }
}
