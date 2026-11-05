import { Hono } from 'hono';
import type { AppConfig } from '@/config';
import type { Database } from 'bun:sqlite';
import type { IngestService } from '@/ingest/ingest.service';
import { createAdminController } from './admin.controller';

/**
 * Plain-HTML admin surface for the repo. Mounted at the root so its paths read
 * naturally (`/`, `/games/:id/edit`), while JSON mutations live under
 * `PATCH /games/:id` in the games router.
 */
export function createAdminRouter(deps: {
  config: AppConfig;
  db: Database;
  ingest: IngestService;
}) {
  const router = new Hono();
  const controller = createAdminController(deps);

  router.get('/', controller.home);
  router.get('/games/:id/edit', controller.edit);
  router.post('/games/:id', controller.updateForm);

  return router;
}
