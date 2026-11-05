import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError } from 'zod';
import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import { createGamesRouter } from '@/modules/games/games.routes';
import { createAdminRouter } from '@/modules/admin/admin.routes';
import { renderIndexPage } from '@/modules/web/index.page';
import { createIngestService } from '@/ingest/ingest.service';
import { AppError } from '@/shared/errors';
import { logger } from '@/shared/logger';

export interface AppDeps {
  config: AppConfig;
  db: Database;
}

/**
 * Hono application factory. Accepts dependencies so tests can inject a temp
 * database and config instead of relying on process.env.
 */
export function createApp(deps: AppDeps): Hono {
  const { config, db } = deps;
  const app = new Hono();

  if (config.REPO_CORS_ORIGIN) {
    app.use('*', cors({ origin: config.REPO_CORS_ORIGIN }));
  }

  app.get('/health', (c) =>
    c.json({ status: 'ok', timestamp: new Date().toISOString() }),
  );

  // Self-contained upload page. Served at /upload because the admin console
  // already owns GET /. The page has no external assets and reads its data
  // from the same-origin JSON API.
  app.get('/upload', (c) =>
    c.body(renderIndexPage(), 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    }),
  );

  const ingest = createIngestService({ config, db });
  app.route('/games', createGamesRouter({ config, db, ingest }));
  app.route('/', createAdminRouter({ config, db, ingest }));

  app.notFound((c) => c.json({ message: 'Not found', code: 'NOT_FOUND' }, 404));

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(
        {
          message: err.message,
          code: err.code,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
        err.statusCode as ContentfulStatusCode,
      );
    }
    if (err instanceof ZodError) {
      return c.json(
        {
          message: 'Validation failed',
          code: 'VALIDATION_ERROR',
          details: err.flatten(),
        },
        400,
      );
    }

    logger.error('Unexpected error', {
      message: err.message,
      stack: config.NODE_ENV === 'production' ? undefined : err.stack,
    });
    return c.json(
      {
        message: config.NODE_ENV === 'production' ? 'Internal server error' : err.message,
        code: 'INTERNAL_ERROR',
      },
      500,
    );
  });

  return app;
}
