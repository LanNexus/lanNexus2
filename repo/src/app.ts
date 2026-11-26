import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ZodError } from 'zod';
import type { Database } from 'bun:sqlite';
import type { AppConfig } from '@/config';
import { createGamesRouter } from '@/modules/games/games.routes';
import { createServersRouter } from '@/modules/servers/servers.routes';
import { createAdminRouter } from '@/modules/admin/admin.routes';
import { createIngestService } from '@/ingest/ingest.service';
import { createServerIngestService } from '@/ingest/servers-ingest';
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

  const ingest = createIngestService({ config, db });
  const serverIngest = createServerIngestService({ config, db });
  app.route('/games', createGamesRouter({ config, db, ingest }));
  app.route('/servers', createServersRouter({ config, db, ingest: serverIngest }));
  app.route('/', createAdminRouter({ config, db, ingest }));

  app.notFound((c) => c.json({ message: 'Not found', code: 'NOT_FOUND' }, 404));

  app.onError((err, c) => {
    if (err instanceof AppError) {
      const headers: Record<string, string> = {};
      if (err.code === 'UNAUTHORIZED') {
        // RFC 6750: a 401 response to a bearer challenge should advertise it.
        headers['WWW-Authenticate'] = 'Bearer';
      }
      return c.json(
        {
          message: err.message,
          code: err.code,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
        err.statusCode as ContentfulStatusCode,
        headers,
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
