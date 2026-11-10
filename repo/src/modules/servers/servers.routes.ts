import { Hono } from 'hono';
import type { AppConfig } from '@/config';
import type { Database } from 'bun:sqlite';
import type { ServerIngestService } from '@/ingest/servers-ingest';
import { requireAuthToken } from '@/shared/auth';
import { createServersController } from './servers.controller';

export function createServersRouter(deps: {
  config: AppConfig;
  db: Database;
  ingest: ServerIngestService;
}) {
  const router = new Hono();
  const controller = createServersController(deps);
  const writeAuth = requireAuthToken(deps.config.REPO_AUTH_TOKEN);

  router.get('/', controller.list);
  router.get('/:id/manifest', controller.getManifest);
  router.get('/:id/download', controller.download);
  router.get('/:id', controller.get);
  router.patch('/:id', writeAuth, controller.update);
  router.post('/', writeAuth, controller.upload);
  router.delete('/:id', writeAuth, controller.remove);

  return router;
}
