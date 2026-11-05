import { Hono } from 'hono';
import type { AppConfig } from '@/config';
import type { Database } from 'bun:sqlite';
import type { IngestService } from '@/ingest/ingest.service';
import { createGamesController } from './games.controller';

export function createGamesRouter(deps: { config: AppConfig; db: Database; ingest: IngestService }) {
  const router = new Hono();
  const controller = createGamesController(deps);

  router.get('/', controller.list);
  router.get('/:id/manifest', controller.getManifest);
  router.get('/:id/download', controller.download);
  router.get('/:id/images/:file', controller.getImage);
  router.get('/:id', controller.get);
  router.patch('/:id', controller.update);
  router.post('/', controller.upload);
  router.delete('/:id', controller.remove);

  return router;
}
