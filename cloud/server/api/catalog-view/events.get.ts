import { defineEventHandler, setResponseHeader } from 'h3';
import type { CatalogBrowseResult, ScheduledActivity, ScheduledEvent } from '#shared/catalog';
import { browseCatalogPath, browseEvent, browseGameIcon, readCatalog } from '../../utils/catalog';

function scheduleTime(value?: string) {
  return value ? Date.parse(value) : Number.POSITIVE_INFINITY;
}

export default defineEventHandler(async (event): Promise<CatalogBrowseResult> => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  const filename = browseCatalogPath(event);
  if (!filename) return { state: 'private' };

  const catalog = await readCatalog(filename);
  if (!catalog) return { state: 'unpublished' };
  const schedule = catalog.version === 2 ? catalog : undefined;
  const items: ScheduledEvent[] = catalog.events.map((event, index) => ({
    ...browseEvent(event),
    startDate: schedule?.events[index]?.startDate,
    endDate: schedule?.events[index]?.endDate,
    activities: [],
  }));
  const activities: Array<ScheduledActivity & { eventIndex?: number; gameIndex?: number }> = catalog.activities;
  const unassignedActivities: ScheduledActivity[] = [];
  for (const { eventIndex, gameIndex, ...activity } of activities.toSorted((a, b) => scheduleTime(a.startTime) - scheduleTime(b.startTime))) {
    const parent = eventIndex === undefined ? undefined : items[eventIndex];
    if (parent) {
      const gameIcon = gameIndex === undefined ? undefined : browseGameIcon(schedule?.games[gameIndex]);
      parent.activities.push({ ...activity, gameIcon });
    }
    else unassignedActivities.push(activity);
  }
  items.sort((a, b) => scheduleTime(a.startDate) - scheduleTime(b.startDate));
  return { state: 'ready', items, unassignedActivities };
});
