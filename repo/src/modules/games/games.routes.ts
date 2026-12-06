import { Hono } from 'hono';
import type { AppConfig } from '@/config';
import type { Database } from 'bun:sqlite';
import type { IngestService } from '@/ingest/ingest.service';
import { requireAuthToken } from '@/shared/auth';
import { createGamesController } from './games.controller';
import { createRevisionsController } from '../revisions.controller';

export function createGamesRouter(deps: { config: AppConfig; db: Database; ingest: IngestService }) {
  const router = new Hono();
  const controller = createGamesController(deps);
  const revisions = createRevisionsController(deps.db, 'game', deps.config.REPO_ZIPS_DIR);
  const writeAuth = requireAuthToken(deps.config.REPO_AUTH_TOKEN);

  router.get('/', controller.list);
  router.get('/:id/versions', revisions.list);
  router.post('/:id/versions', writeAuth, controller.upload);
  router.get('/:id/versions/:generation/:revision/manifest', revisions.manifest);
  router.get('/:id/versions/:generation/:revision/download', revisions.download);
  router.post('/:id/versions/:generation/:revision/promote', writeAuth, controller.promote);
  router.get('/:id/manifest', controller.getManifest);
  router.get('/:id/download', controller.download);
  router.get('/:id/images/:file', controller.getImage);
  router.get('/:id', controller.get);
  router.patch('/:id', writeAuth, controller.update);
  router.post('/', writeAuth, controller.upload);
  router.delete('/:id', writeAuth, controller.remove);

  return router;
}
