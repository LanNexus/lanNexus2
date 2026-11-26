import { Hono } from 'hono';
import type { AppConfig } from '@/config';
import type { Database } from 'bun:sqlite';
import type { IngestService } from '@/ingest/ingest.service';
import { requireAdminBasic } from '@/shared/auth';
import { createAdminController } from './admin.controller';

/**
 * Plain-HTML admin surface for the repo. Mounted at the root so its paths read
 * naturally (`/`, `/games/:id/edit`). All routes are protected with HTTP Basic
 * against `REPO_AUTH_TOKEN` when one is configured; the bearer-protected JSON
 * API lives under `PATCH /games/:id` in the games router.
 */
export function createAdminRouter(deps: {
  config: AppConfig;
  db: Database;
  ingest: IngestService;
}) {
  const router = new Hono();
  const controller = createAdminController(deps);

  // HTTP Basic against the configured token protects every admin route,
  // including the form POST; browsers resend cached credentials same-origin.
  router.use('*', requireAdminBasic(deps.config.REPO_AUTH_TOKEN));

  router.get('/', controller.home);
  router.get('/games/:id/edit', controller.edit);
  router.post('/games/:id', controller.updateForm);

  return router;
}
