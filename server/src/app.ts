import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { APP_ASSET_ROOT, APP_ROOT, env } from './config';
import { requestLogger } from './middleware/request-logger';
import { errorHandler } from './middleware/error';
import { authRouter } from './modules/auth/auth.routes';
import { desktopAuthRouter } from '@/modules/auth/desktop.routes';
import { keysRouter } from './modules/keys/keys.routes';
import { gamesRouter } from './modules/games/games.routes';
import { adminRouter } from './modules/admin/admin.routes';
import { brandingRouter } from './modules/admin/branding.routes';
import { avatarsRouter } from './modules/avatars/avatars.routes';
import { playSessionsRouter } from './modules/play-sessions/play-sessions.routes';
import { activitiesRouter } from './modules/activities/activities.routes';
import { eventsRouter } from './modules/events/events.routes';
import { eventMembersRouter } from './modules/event-members/event-members.routes';
import { oauthRouter } from './modules/oauth/oauth.routes';
import { agentsRouter } from './modules/agents/agents.routes';
import { reposRouter } from './modules/repos/repos.routes';
import { queryRouter } from './modules/query/query.routes';
import { serversRouter } from './modules/servers/servers.routes';
import { libraryFilesRouter } from '@/modules/library-files/library-files.routes';
import { handleBlocklyMcp } from '@/modules/mcp/blockly-mcp';
import { authenticate } from '@/middleware/auth';
import { authorize } from '@/shared/permissions/authorize';
import { role, ROLES } from '@/shared/permissions';
import { createConfigContentParser } from '@/modules/servers/servers.config-content-parser';
import {
  SERVER_CONFIG_UPLOAD_DIR,
  SERVER_ARCHIVE_UPLOAD_DIR,
  ARCHIVE_UPLOAD_DIR,
  EXTENSION_MIME,
} from './middleware/upload';

export function createApp() {
  const app = express();
  const clientDistDir = path.join(APP_ASSET_ROOT, 'client');
  const clientIndexPath = path.join(clientDistDir, 'index.html');

  // Security
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        'img-src': [
          "'self'",
          'data:',
          'https://images.igdb.com',
          'https://cdn2.steamgriddb.com',
          'https://shared.akamai.steamstatic.com',
          'https://static.blockly.com',
        ],
        'upgrade-insecure-requests': env.NODE_ENV === 'production' ? [] : null,
      },
    },
  }));
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));

  // Include authentication, validation and body-parser errors in no-store policy.
  app.use(`${env.API_PREFIX}/servers/:id/configs/:configId/content`, (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(`${env.API_PREFIX}/servers/:id/rcon`, (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Only moderator and admin config writes may use the larger JSON parser. The existing
  // server route still performs validation and handles the actual update.
  app.put(`${env.API_PREFIX}/servers/:id/configs/:configId/content`,
    authenticate, authorize(role(ROLES.MODERATOR)), createConfigContentParser());

  // Body parsing
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // Logging
  app.use(requestLogger);

  // Health check
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Static file serving for uploads. The archive-specific mount must come
  // first: Express uses the first matching handler, so mounting the generic
  // /uploads handler above it would bypass the forced-download headers.
  app.use('/uploads/games/archives', express.static(path.join(APP_ROOT, 'public', 'uploads', 'games', 'archives'), {
    setHeaders: (res) => res.setHeader('Content-Disposition', 'attachment'),
  }));
  // Server config files are agent-downloaded; force a download so an uploaded
  // HTML file can never be rendered in the browser origin.
  app.use('/uploads/servers/archives', express.static(SERVER_ARCHIVE_UPLOAD_DIR, {
    setHeaders: (res) => res.setHeader('Content-Disposition', 'attachment'),
  }));
  app.use('/uploads/servers/configs', express.static(SERVER_CONFIG_UPLOAD_DIR, {
    setHeaders: (res) => res.setHeader('Content-Disposition', 'attachment'),
  }));
  // Catch-all for everything under /uploads. This also covers encoded-path
  // bypasses of the mounts above (e.g. /uploads//servers/configs/x.html), so
  // the safe headers must be applied here as well.
  app.use('/uploads', express.static(path.join(APP_ROOT, 'public', 'uploads'), {
    setHeaders: (res, filePath) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (
        filePath.startsWith(SERVER_CONFIG_UPLOAD_DIR + path.sep) ||
        filePath.startsWith(SERVER_ARCHIVE_UPLOAD_DIR + path.sep) ||
        filePath.startsWith(ARCHIVE_UPLOAD_DIR + path.sep)
      ) {
        res.setHeader('Content-Disposition', 'attachment');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      if (ext in EXTENSION_MIME) {
        // Force a safe image type; never trust the uploaded filename.
        res.setHeader('Content-Type', EXTENSION_MIME[ext] ?? 'application/octet-stream');
      } else {
        // Unknown extension: download only, never render.
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', 'attachment');
      }
    },
  }));

  // Routes
  app.all(`${env.API_PREFIX}/mcp/blockly`, handleBlocklyMcp);
  app.use(env.API_PREFIX, authRouter);
  app.use(env.API_PREFIX, desktopAuthRouter);
  app.use(`${env.API_PREFIX}/games`, keysRouter);
  app.use(`${env.API_PREFIX}/games`, gamesRouter);
  app.use(`${env.API_PREFIX}/admin`, adminRouter);
  app.use(`${env.API_PREFIX}/branding`, brandingRouter);
  app.use(`${env.API_PREFIX}/avatars`, avatarsRouter);
  app.use(`${env.API_PREFIX}/games`, playSessionsRouter);
  app.use(env.API_PREFIX, playSessionsRouter);
  app.use(`${env.API_PREFIX}/activities`, activitiesRouter);
  app.use(`${env.API_PREFIX}/events`, eventsRouter);
  app.use(`${env.API_PREFIX}/event-members`, eventMembersRouter);
  app.use(`${env.API_PREFIX}/agents`, agentsRouter);
  app.use(`${env.API_PREFIX}/repos`, reposRouter);
  app.use(`${env.API_PREFIX}/servers`, serversRouter);
  app.use(`${env.API_PREFIX}/library-files`, libraryFilesRouter);
  app.use(`${env.API_PREFIX}/query`, queryRouter);
  app.use(env.API_PREFIX, oauthRouter);

  if (existsSync(clientIndexPath)) {
    app.use(express.static(clientDistDir));
    app.get('*', (req, res, next) => {
      if (
        req.path === env.API_PREFIX ||
        req.path.startsWith(`${env.API_PREFIX}/`) ||
        req.path === '/uploads' ||
        req.path.startsWith('/uploads/')
      ) {
        next();
        return;
      }

      if (!req.accepts('html')) {
        next();
        return;
      }

      res.sendFile(clientIndexPath);
    });
  }

  // Error handler (must be last)
  app.use(errorHandler);

  return app;
}
