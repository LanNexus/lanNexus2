import path from 'node:path';
import { APP_ROOT } from '@/config';

/** Path-only helpers: importing bundle schemas/planners must not mutate storage. */
export const LIBRARY_FILES_DIR = path.join(APP_ROOT, 'data', 'library-files');

export function libraryFilePath(filename: string): string | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.zip$(?![\s\S])/.test(filename)) return null;
  return path.join(LIBRARY_FILES_DIR, filename);
}
