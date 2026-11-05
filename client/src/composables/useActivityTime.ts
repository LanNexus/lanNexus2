import type { Activity } from '../api/activities';

/**
 * Compute the default start time for a new activity: the end of the latest activity
 * that hasn't finished yet (so new activities chain back-to-back).
 */
export function computeDefaultStartTime(activities: Activity[]): Date {
  const safeActivities = Array.isArray(activities) ? activities : [];
  const now = new Date();
  const relevant = safeActivities.filter((e) => new Date(e.endTime).getTime() > now.getTime());

  if (relevant.length === 0) return now;

  const latestEnd = relevant.reduce((max, e) =>
    new Date(e.endTime).getTime() > max ? new Date(e.endTime).getTime() : max,
    0,
  );

  return new Date(latestEnd);
}
