import { sql } from 'drizzle-orm';
import { playSessions, type PlaySession } from '@/db/schema';

export const TRACKING_HEARTBEAT_MS = 30_000;
export const TRACKING_GRACE_MS = 120_000;

// Tracked runs only count confirmed intervals. Legacy manual sessions still
// count wall-clock time, preserving the existing HTTP API.
export const durationSeconds = sql`COALESCE(${playSessions.trackedSeconds}, COALESCE(${playSessions.endedAt}, CAST(strftime('%s','now') AS INTEGER)) - ${playSessions.startedAt})`;

export function confirmedSeconds(session: PlaySession, now: Date): number {
  const elapsed = session.lastSeenAt
    ? Math.max(0, Math.floor(now.getTime() / 1000) - Math.floor(session.lastSeenAt.getTime() / 1000))
    : 0;
  return (session.trackedSeconds ?? 0)
    + (!session.endedAt && elapsed * 1000 < TRACKING_GRACE_MS ? elapsed : 0);
}
