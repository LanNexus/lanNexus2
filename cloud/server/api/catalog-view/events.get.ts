import { defineEventHandler, setResponseHeader } from 'h3';
import type { CatalogBrowseResult } from '#shared/catalog';
import { browseCatalogPath, readCatalog, scheduleTime, summarizeEvent } from '../../utils/catalog';

export default defineEventHandler(async (event): Promise<CatalogBrowseResult> => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  const filename = browseCatalogPath(event);
  if (!filename) return { state: 'private' };

  const catalog = await readCatalog(filename);
  if (!catalog) return { state: 'unpublished' };
  const now = Date.now();
  const items = catalog.events.map((entry, index) => summarizeEvent(entry, index, now));
  const unassignedActivities = catalog.version === 1 ? catalog.activities : catalog.activities
    .filter(activity => activity.eventIndex === undefined || !items[activity.eventIndex])
    .sort((a, b) => scheduleTime(a.startTime) - scheduleTime(b.startTime))
    .map(({ eventIndex, gameIndex, ...activity }) => activity);
  items.sort((a, b) => {
    if (a.isPast !== b.isPast) return Number(a.isPast) - Number(b.isPast);
    return a.isPast
      ? scheduleTime(b.endDate) - scheduleTime(a.endDate)
      : scheduleTime(a.startDate) - scheduleTime(b.startDate);
  });
  return { state: 'ready', items, unassignedActivities };
});
