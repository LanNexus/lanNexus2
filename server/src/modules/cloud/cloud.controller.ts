import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { env } from '@/config';
import { db } from '@/db/client';
import { activities, cloudSettings, events, games, servers } from '@/db/schema';
import { BadGatewayError, BadRequestError, ConflictError, ForbiddenError } from '@/shared/errors';
import type { SaveCloudSettingsInput } from '@/modules/cloud/cloud.validation';
import { prepareCloudArtwork } from '@/modules/cloud/cloud.artwork';
import { eventPricing } from '@/modules/events/events.pricing';
import { getBranding } from '@/modules/admin/branding';
import { identitySyncStatus } from '@/modules/cloud/cloud-identity.service';
import { getIntegrationSettings } from '@/modules/integrations/integrations.service';

const MAX_METADATA_BYTES = 4 * 1024 * 1024;
const MAX_CATALOG_BYTES = 48 * 1024 * 1024;
const MAX_SECTION_ITEMS = 10_000;
const SETTINGS_ID = 1;
const settingsRow = eq(cloudSettings.id, SETTINGS_ID);
const settingsFields = { url: cloudSettings.url, token: cloudSettings.token };

type Settings = Pick<typeof cloudSettings.$inferSelect, 'url' | 'token'>;

const legacySettings: Settings = {
  url: env.CLOUD_URL ?? null,
  token: env.CLOUD_URL ? env.CLOUD_PUSH_TOKEN ?? null : null,
};

let pushing = false;

function requireWebAdmin(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.sessionKind !== 'web') throw new ForbiddenError('A web administrator session is required');
}

function publicSettings({ url, token }: Settings) {
  return {
    url,
    hasToken: Boolean(token),
    configured: Boolean(url && token),
    signIn: identitySyncStatus(),
  };
}

function readSettings() {
  return db.select(settingsFields).from(cloudSettings).where(settingsRow).get() ?? legacySettings;
}

export async function getCloudSettings(req: Request, res: Response) {
  requireWebAdmin(req, res);
  return publicSettings(readSettings());
}

export async function saveCloudSettings(req: Request, res: Response) {
  requireWebAdmin(req, res);
  const input = req.body as SaveCloudSettingsInput;
  return db.transaction((tx) => {
    const previous = tx.select(settingsFields).from(cloudSettings).where(settingsRow).get() ?? legacySettings;
    const { url } = input;
    // Only reuse an existing credential for the origin it was saved against.
    const token = input.token === undefined && url === previous.url ? previous.token : input.token ?? null;
    const saved = { url, token };
    tx.insert(cloudSettings).values({ id: SETTINGS_ID, ...saved })
      .onConflictDoUpdate({ target: cloudSettings.id, set: saved }).run();
    return publicSettings(saved);
  }, { behavior: 'immediate' });
}

async function publishDiscord(url: string, catalogToken: string) {
  const { cloudDiscordManaged, cloudDiscordClientId: clientId, cloudDiscordClientSecret: clientSecret } = getIntegrationSettings();
  if (!cloudDiscordManaged) return false;
  const identityToken = env.CLOUD_IDENTITY_TOKEN;
  if (!identityToken || env.CLOUD_IDENTITY_URL !== url) {
    throw new BadGatewayError('Catalog published, but Cloud Discord requires an account pairing to the same Cloud URL.');
  }
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new BadGatewayError('Catalog published. Save both Cloud Discord credentials, or clear both to disable sign-in.');
  }
  const discord = clientId && clientSecret ? {
    clientId, clientSecret, redirectUri: new URL('/api/identity/discord/callback', url).href,
  } : null;
  const response = await fetch(new URL('/api/v1/integrations/discord', url), {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${identityToken}`,
      'X-Cloud-Catalog-Authorization': `Bearer ${catalogToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ discord }),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  await response?.body?.cancel().catch(() => undefined);
  if (response?.status !== 204) {
    throw new BadGatewayError('Catalog published, but Cloud did not confirm the Discord settings. Check the Cloud version and pairing, then push again.');
  }
  return true;
}

export async function pushCloudCatalog(req: Request, res: Response) {
  requireWebAdmin(req, res);
  if (!req.is('application/json')) throw new BadRequestError('Send a JSON request to push to Cloud');
  const { url, token } = readSettings();
  if (!url || !token) throw new BadRequestError('Cloud is not configured');
  if (pushing) throw new ConflictError('A Cloud push is already in progress');

  pushing = true;
  try {
    const limit = MAX_SECTION_ITEMS + 1;
    const published = eq(games.status, 'Published');
    const { branding, ...sections } = db.transaction((tx) => ({
      branding: getBranding(),
      games: tx.select({
        id: games.id, name: games.name, description: games.description,
        imageCard: games.imageCard, headerImage: games.headerImage, heroImage: games.heroImage,
        icon: games.icon, logo: games.logo,
      })
        .from(games).where(published).orderBy(games.name, games.id).limit(limit).all(),
      servers: tx.select({ gameId: servers.gameId, name: servers.name, description: servers.description })
        .from(servers).innerJoin(games, eq(servers.gameId, games.id)).where(published)
        .orderBy(servers.name, servers.id).limit(limit).all(),
      events: tx.select({
        id: events.id, name: events.name, description: events.description,
        venue: events.venue, prices: events.prices, ticketTypes: events.ticketTypes,
        startDate: events.startDate, endDate: events.endDate, logoUrl: events.logoUrl,
      })
        .from(events).orderBy(events.name, events.id).limit(limit).all(),
      activities: tx.select({
        name: activities.title, description: activities.description,
        eventId: activities.eventId, gameId: activities.gameId, startTime: activities.startTime, endTime: activities.endTime,
      })
        .from(activities).orderBy(activities.title, activities.id).limit(limit).all(),
    }));
    const counts = {
      games: sections.games.length,
      servers: sections.servers.length,
      events: sections.events.length,
      activities: sections.activities.length,
    };
    if (Object.values(counts).some((count) => count > MAX_SECTION_ITEMS)) {
      throw new BadRequestError('Cloud accepts at most 10,000 entries per category');
    }
    const now = Date.now();
    const upcoming = new Set(sections.events.filter(event => event.startDate.getTime() >= now).map(event => event.id));
    const eventIndexes = new Map(sections.events.map((event, index) => [event.id, index]));
    const gameIndexes = new Map(sections.games.map((game, index) => [game.id, index]));
    const featuredByEvent = new Map<string, Set<number>>();
    const featuredGameIds = new Set<string>();
    const eventGameIds = new Set<string>();
    for (const { eventId, gameId } of sections.activities.toSorted((a, b) => a.startTime.getTime() - b.startTime.getTime())) {
      if (!eventId || !gameId) continue;
      const gameIndex = gameIndexes.get(gameId);
      if (gameIndex === undefined) continue;
      eventGameIds.add(gameId);
      if (!upcoming.has(eventId)) continue;
      const lineup = featuredByEvent.get(eventId) ?? new Set<number>();
      lineup.add(gameIndex);
      featuredByEvent.set(eventId, lineup);
      featuredGameIds.add(gameId);
    }

    const preparation = AbortSignal.timeout(120_000);
    const { artwork, byGame, byEvent, gameIcons, logo, featured, unavailable } = await prepareCloudArtwork(
      sections.games, sections.events, branding.logoUrl, featuredGameIds, eventGameIds, preparation,
    )
      .catch((error) => {
        if (preparation.aborted) throw new BadGatewayError('Preparing Cloud artwork took too long');
        throw error;
      });
    const metadata = {
      version: 2,
      branding: {
        name: branding.signInName ?? env.SERVER_NAME,
        logo,
        slogan: branding.slogan ?? undefined,
        description: branding.description ?? undefined,
      },
      games: sections.games.map(({ id, name, description }) => ({
        name, description, image: byGame.get(id), icon: gameIcons.get(id),
        ...featured.get(id),
      })),
      servers: sections.servers.map(({ gameId, name, description }) => ({ name, description, image: byGame.get(gameId) })),
      events: sections.events.map(({ id, name, description, venue, prices, ticketTypes, startDate, endDate }) => ({
        name, description, venue, ...eventPricing(prices, ticketTypes),
        startDate: startDate.toISOString(), endDate: endDate.toISOString(),
        featuredGames: [...(featuredByEvent.get(id) ?? [])],
        image: byEvent.get(id),
      })),
      activities: sections.activities.map(({ name, description, eventId, gameId, startTime, endTime }) => ({
        name, description, eventIndex: eventId === null ? undefined : eventIndexes.get(eventId),
        gameIndex: eventId && gameId ? gameIndexes.get(gameId) : undefined,
        startTime: startTime.toISOString(), endTime: endTime.toISOString(),
      })),
    };
    if (Buffer.byteLength(JSON.stringify(metadata)) > MAX_METADATA_BYTES) {
      throw new BadRequestError('Cloud catalog metadata exceeds the 4 MiB limit');
    }
    const body = JSON.stringify({ ...metadata, artwork });
    if (Buffer.byteLength(body) > MAX_CATALOG_BYTES) {
      throw new BadRequestError('The Cloud catalog upload exceeds the 48 MiB limit');
    }

    let response: globalThis.Response;
    try {
      response = await fetch(new URL('/api/v1/catalog', url), {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new BadGatewayError('Cloud did not confirm the push. Check the connection and try again.');
    }
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401 || response.status === 403) {
      throw new BadGatewayError('Cloud rejected the push token');
    }
    if (response.status !== 204) {
      throw new BadGatewayError(`Cloud did not accept the catalog (HTTP ${response.status})`);
    }

    const cloudDiscordPublished = await publishDiscord(url, token);
    res.status(200);
    return { counts, unavailableArtwork: unavailable, cloudDiscordPublished };
  } finally {
    pushing = false;
  }
}
