import { createError, defineEventHandler, getRouterParam, setResponseHeader } from 'h3';
import type { ScheduledEvent } from '#shared/catalog';
import { browseCatalogPath, browseEvent, browseGameIcon, catalogEventId, readCatalog, scheduleTime, summarizeEvent } from '../../../utils/catalog';
import { publishedTicketOffer } from '../../../utils/ticket-orders';

export default defineEventHandler(async (event): Promise<ScheduledEvent> => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  const id = getRouterParam(event, 'id');
  const filename = browseCatalogPath(event);
  const catalog = filename && id ? await readCatalog(filename) : null;
  const legacyId = id?.startsWith('legacy-');
  const index = catalog?.events.findIndex((entry, index) => legacyId
    ? catalogEventId(entry, index) === id
    : entry.id === id) ?? -1;
  const entry = catalog?.events[index];
  if (!entry) throw createError({ statusCode: 404, statusMessage: 'Event not found' });

  const summary = summarizeEvent(entry, index, Date.now());
  const schedule = catalog?.version === 2 ? catalog : undefined;
  const activities = schedule?.activities
    .filter(activity => activity.eventIndex === index)
    .sort((a, b) => scheduleTime(a.startTime) - scheduleTime(b.startTime))
    .map(({ eventIndex, gameIndex, ...activity }) => ({
      ...activity, gameIcon: gameIndex === undefined ? undefined : browseGameIcon(schedule.games[gameIndex]),
    })) ?? [];
  const offer = !summary.isPast && useRuntimeConfig(event).identityPath ? publishedTicketOffer(entry) : undefined;
  return {
    ...browseEvent(entry),
    ...summary,
    activities,
    ticketOffer: offer && { eventId: offer.eventId, revision: offer.revision },
  };
});
