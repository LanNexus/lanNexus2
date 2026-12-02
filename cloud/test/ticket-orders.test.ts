import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CatalogBrowseResult, ScheduledEvent } from '../shared/catalog';
import type { TicketOrder, TicketOrderResult } from '../shared/ticket-orders';

test('ticket reservations use current terms and sync securely to the matching LAN event', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cloud-ticket-orders-'));
  function reservePort() {
    const socket = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const port = socket.port!;
    socket.stop();
    return port;
  }
  const port = reservePort();
  const origin = `http://127.0.0.1:${port}`;
  const token = 'ticket-catalog-test-token'.repeat(2);
  const cloud = Bun.spawn(['bun', '.output/server/index.mjs'], {
    cwd: join(import.meta.dir, '..'),
    env: {
      ...process.env,
      NITRO_HOST: '127.0.0.1', NITRO_PORT: String(port),
      NUXT_IDENTITY_PATH: join(root, 'identity.sqlite'),
      NUXT_CATALOG_PATH: join(root, 'catalog.json'),
      NUXT_CATALOG_TOKEN: token, NUXT_CATALOG_VISIBILITY: 'public',
    },
    stdout: 'ignore', stderr: 'inherit',
  });
  const client = (base: string) => (path: string, method = 'GET', body?: object, headers?: Record<string, string>) =>
    fetch(base + path, {
      method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
  const request = client(origin);
  let lan: ReturnType<typeof Bun.spawn> | undefined;
  const orders = '/api/ticket-orders';
  const published = {
    id: crypto.randomUUID(),
    name: 'Game night',
    description: null,
    startDate: '2099-06-01T12:00:00.000Z',
    endDate: '2099-06-01T22:00:00.000Z',
    ticketTypes: [{ name: 'Player', pricing: 'fixed', price: '10' }],
  };
  const { id: _id, ...oldEntry } = published;
  const pastEvent = {
    ...published, id: crypto.randomUUID(), name: 'Past event',
    startDate: '2020-01-01T10:00:00.000Z', endDate: '2020-01-01T22:00:00.000Z',
  };
  const republish = async (
    events: Array<Omit<typeof published, 'id'> & { id?: string }>,
    activities: Array<{ name: string; description: null; eventIndex?: number }> = [],
  ) => {
    const response = await request('/api/v1/catalog', 'PUT', {
      version: 2, games: [], servers: [], activities, artwork: {}, events,
    }, { Authorization: `Bearer ${token}` });
    expect(response.ok).toBe(true);
  };
  async function browse() {
    const catalog = await (await request('/api/catalog-view/events')).json() as CatalogBrowseResult;
    if (catalog.state !== 'ready') throw new Error('Expected a published catalog');
    return catalog.items;
  }
  async function details(id: string) {
    const response = await request(`/api/catalog-view/events/${id}`);
    expect(response.status).toBe(200);
    return await response.json() as ScheduledEvent;
  }
  async function register(username: string) {
    const response = await request('/api/identity/register', 'POST', {
      username, displayName: username, email: `${username}@example.test`, password: 'ticket-test-password',
    });
    expect(response.ok).toBe(true);
    return { Cookie: response.headers.getSetCookie()[0]!.split(';')[0]! };
  }
  async function waitFor(url: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await fetch(url).catch(() => null))?.ok) return;
      await Bun.sleep(50);
    }
    throw new Error(`Service did not start: ${url}`);
  }
  try {
    await waitFor(`${origin}/api/identity/account`);
    const lanPort = reservePort();
    const lanOrigin = `http://127.0.0.1:${lanPort}`;
    lan = Bun.spawn(['bun', 'src/server.ts'], {
      cwd: join(import.meta.dir, '../../server'),
      env: {
        ...process.env, NODE_ENV: 'test', PORT: String(lanPort), APP_URL: lanOrigin, FRONTEND_URL: lanOrigin,
        DATABASE_PATH: join(root, 'lan.sqlite'), MDNS_ENABLED: 'false', UDP_DISCOVERY_ENABLED: 'false',
        CLOUD_URL: origin, CLOUD_PUSH_TOKEN: token, CLOUD_IDENTITY_URL: '', CLOUD_IDENTITY_TOKEN: '',
      },
      stdout: 'ignore', stderr: 'inherit',
    });
    await waitFor(`${lanOrigin}/health`);
    const lanRequest = client(lanOrigin);
    async function registerLocally(name: string) {
      const response = await lanRequest('/api/v1/auth/register', 'POST', {
        email: `${name}@example.test`, password: 'ticket-test-password',
      });
      expect(response.status).toBe(201);
      return { Cookie: response.headers.getSetCookie()[0]!.split(';')[0]! };
    }
    const staff = await registerLocally('staff');
    const player = await registerLocally('player');
    const created = await lanRequest('/api/v1/events', 'POST', oldEntry, staff);
    expect(created.status).toBe(201);
    published.id = (await created.json()).id;
    expect((await lanRequest('/api/v1/admin/cloud/push', 'POST', {}, staff)).ok).toBe(true);
    expect((await browse()).map(event => event.id)).toEqual([published.id]);
    await republish([pastEvent, published, { ...oldEntry, name: 'Legacy catalog event' }], [
      { name: 'Upcoming LAN check-in', description: null, eventIndex: 1 },
      { name: 'Past LAN check-in', description: null, eventIndex: 0 },
      { name: 'Standalone games', description: null },
    ]);
    const events = await browse();
    expect(events.at(-1)).toMatchObject({ id: pastEvent.id, isPast: true });
    const currentEvent = await details(published.id);
    const firstOffer = currentEvent.ticketOffer;
    expect(firstOffer?.eventId).toBe(published.id);
    const legacyEvent = events.find(event => event.name === 'Legacy catalog event');
    expect((await details(legacyEvent!.id)).ticketOffer).toBeUndefined();
    expect((await details(pastEvent.id)).ticketOffer).toBeUndefined();
    const selection = { ...firstOffer!, tickets: [{ index: 0, quantity: 2 }] };
    expect((await request(orders, 'POST', selection)).status).toBe(401);
    const directory = await (await request('/events')).text();
    expect(directory).toContain(`/events/${published.id}`);
    expect(directory).toContain('Past events');
    expect(directory).not.toContain('Upcoming LAN check-in');
    const eventPage = await (await request(`/events/${published.id}`)).text();
    expect(eventPage).toContain('Sign in to reserve tickets');
    expect(eventPage).toContain('Upcoming LAN check-in');
    expect(eventPage).not.toContain('Past LAN check-in');
    const pastPage = await (await request(`/events/${pastEvent.id}`)).text();
    expect(pastPage).toContain('This event has ended.');
    expect(pastPage).toContain('Past LAN check-in');
    expect(pastPage).not.toContain('Reserve tickets');
    expect(await (await request('/activities')).text()).toContain('Standalone games');
    expect((await request(`/events/${crypto.randomUUID()}`)).status).toBe(404);
    const alice = await register('alice');
    const bob = await register('bobby');
    expect((await request(orders, 'POST', selection, { ...alice, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    await republish([{ ...published, ticketTypes: [{ ...published.ticketTypes[0]!, price: '12' }] }]);
    expect((await request(orders, 'POST', selection, alice)).status).toBe(409);
    const offer = (await details(published.id)).ticketOffer!;
    expect((await request(orders, 'POST', { ...offer, tickets: [{ index: 1, quantity: 2 }] }, alice)).status).toBe(400);
    expect((await request(orders, 'POST', { ...offer, tickets: [{ index: 0, quantity: 21 }] }, alice)).status).toBe(400);
    const freshSelection = { ...offer, tickets: selection.tickets };
    const responses = await Promise.all([
      request(orders, 'POST', freshSelection, alice),
      request(orders, 'POST', freshSelection, alice),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 201]);
    const reservations = await Promise.all(responses.map(async response => await response.json() as TicketOrderResult));
    const order = reservations[0]!.order;
    expect(reservations[1]!.order).toEqual(order);
    expect(order.tickets).toEqual([{ name: 'Player', pricing: 'fixed', price: '12', quantity: 2 }]);

    await republish([]);
    const retry = await request(orders, 'POST', freshSelection, alice);
    expect(await retry.json()).toEqual({ order, created: false });
    expect(await (await request(orders, 'GET', undefined, alice)).json()).toEqual({ items: [order] });
    expect(await (await request(orders, 'GET', undefined, bob)).json()).toEqual({ items: [] });
    expect(await (await request('/orders', 'GET', undefined, alice)).text()).toContain(order.id);
    expect(await (await request('/orders', 'GET', undefined, bob)).text()).not.toContain(order.id);
    const cli = Bun.spawn(['bun', 'scripts/ticket-orders.ts', published.id], {
      cwd: join(import.meta.dir, '..'),
      env: { ...process.env, NUXT_IDENTITY_PATH: join(root, 'identity.sqlite') },
      stdout: 'pipe', stderr: 'inherit',
    });
    const exported = await new Response(cli.stdout).json() as Array<TicketOrder & { username: string }>;
    expect(await cli.exited).toBe(0);
    expect(exported).toEqual([{ ...order, username: 'alice', displayName: 'alice' }]);

    const localOrders = `/api/v1/events/${published.id}/ticket-orders`;
    const cloudAuth = { Authorization: `Bearer ${token}` };
    expect((await request(localOrders, 'GET', undefined, alice)).status).toBe(401);
    expect((await request(localOrders, 'GET', undefined, { ...cloudAuth, Origin: origin })).status).toBe(403);
    expect((await lanRequest(localOrders)).status).toBe(401);
    expect((await lanRequest(localOrders, 'GET', undefined, player)).status).toBe(403);
    expect(await (await lanRequest(localOrders, 'GET', undefined, staff)).json()).toMatchObject({ items: [], syncedAt: null });

    // Fill a second export page and confirm the LAN imports every order exactly once.
    const identity = new Database(join(root, 'identity.sqlite'));
    try {
      identity.exec('PRAGMA foreign_keys = ON');
      const addAccount = identity.query('INSERT INTO accounts (id, username, displayName, verifier) VALUES (?, ?, ?, ?)');
      const addOrder = identity.query('INSERT INTO ticket_orders VALUES (?, ?, ?, ?, ?, ?, ?)');
      identity.transaction(() => {
        for (let index = 0; index < 100; index++) {
          const account = crypto.randomUUID();
          addAccount.run(account, `fixture-${index}`, `Fixture ${index}`, 'unused');
          addOrder.run(crypto.randomUUID(), account, published.id, order.eventName, order.eventStartDate,
            '2000-01-01T00:00:00.000Z', JSON.stringify(order.tickets));
        }
      })();

      expect(await (await lanRequest(`${localOrders}/sync`, 'POST', {}, staff)).json()).toMatchObject({ total: 101 });
      const saved = await (await lanRequest(localOrders, 'GET', undefined, staff)).json();
      expect(saved.meta.total).toBe(101);
      expect(saved.items[0]).toEqual({
        id: order.id, username: 'alice', displayName: 'alice', createdAt: order.createdAt, tickets: order.tickets,
      });

      expect((await lanRequest('/api/v1/admin/cloud', 'PUT', { url: origin, token: 'x'.repeat(32) }, staff)).ok).toBe(true);
      expect((await lanRequest(`${localOrders}/sync`, 'POST', {}, staff)).status).toBe(502);
      expect(await (await lanRequest(localOrders, 'GET', undefined, staff)).json()).toEqual(saved);
      expect((await lanRequest('/api/v1/admin/cloud', 'PUT', { url: origin, token }, staff)).ok).toBe(true);
      identity.run("DELETE FROM accounts WHERE username LIKE 'fixture-%'");
      expect(await (await lanRequest(`${localOrders}/sync`, 'POST', {}, staff)).json()).toMatchObject({ total: 1 });
      expect(await (await lanRequest(localOrders, 'GET', undefined, staff)).json()).toMatchObject({ items: [saved.items[0]] });
    } finally {
      identity.close();
    }
  } finally {
    cloud.kill();
    lan?.kill();
    await Promise.all([cloud.exited, lan?.exited]);
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
