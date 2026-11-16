import { AppError } from '@/shared/errors';

/** Shared by game/server uploads and scanners. No waiting queue of large HTTP
 * bodies: callers retry a busy service rather than retaining unbounded work. */
let active = 0;
export const MAX_CONCURRENT_INGESTS = 2;

export function acquireIngest(): () => void {
  if (active >= MAX_CONCURRENT_INGESTS) {
    throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Repository ingestion is busy; retry later');
  }
  active += 1;
  let released = false;
  return () => {
    if (!released) active -= 1;
    released = true;
  };
}
