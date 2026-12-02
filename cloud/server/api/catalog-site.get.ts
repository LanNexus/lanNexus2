import { defineEventHandler, setResponseHeader } from 'h3';
import type { CatalogSite, FeaturedGame } from '#shared/catalog';
import { browseCatalogPath, browseEvent, browseGameIcon, catalogArtworkUrl, catalogEventId, eventGameIndexes, readCatalog } from '../utils/catalog';

export default defineEventHandler(async (event): Promise<CatalogSite> => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  const filename = browseCatalogPath(event);
  const catalog = filename ? await readCatalog(filename) : null;
  const scheduled = catalog?.version === 2 ? catalog : undefined;
  const branding = scheduled?.branding;
  const now = Date.now();
  const upcomingEvents = scheduled?.events
    .map((event, index) => ({ ...event, index, startsAt: Date.parse(event.startDate ?? '') }))
    .filter(event => event.startsAt >= now)
    .sort((a, b) => a.startsAt - b.startsAt) ?? [];
  const nextEvent = upcomingEvents[0];
  const games: FeaturedGame[] = [];
  if (scheduled && nextEvent) {
    for (const index of new Set(eventGameIndexes(nextEvent))) {
      const game = scheduled.games[index];
      if (!game) continue;
      const hero = game.hero ?? game.image;
      games.push({
        name: game.name,
        heroUrl: hero ? catalogArtworkUrl(hero) : undefined,
        logoUrl: game.logo ? catalogArtworkUrl(game.logo) : undefined,
      });
    }
  }
  return {
    logoUrl: branding?.logo ? catalogArtworkUrl(branding.logo) : undefined,
    slogan: branding?.slogan,
    description: branding?.description,
    featuredEvent: nextEvent && games.length ? { name: nextEvent.name, games } : undefined,
    events: upcomingEvents.slice(0, 3).map(event => ({
      ...browseEvent(event),
      id: catalogEventId(event, event.index),
      gameIcons: [...new Set(eventGameIndexes(event))]
        .map(index => browseGameIcon(scheduled?.games[index]))
        .filter(icon => icon !== undefined),
    })),
  };
});
