import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'node:path';
import { env } from './config';
import { requestLogger } from './middleware/request-logger';
import { errorHandler } from './middleware/error';
import { authRouter } from './modules/auth/auth.routes';
import { gamesRouter } from './modules/games/games.routes';

export function createApp() {
  const app = express();

  // Security
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));

  // Body parsing
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // Logging
  app.use(requestLogger);

  // Health check
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Static file serving for uploads
  app.use('/uploads', express.static(path.join(process.cwd(), 'public', 'uploads')));

  // Routes
  app.use(env.API_PREFIX, authRouter);
  app.use(`${env.API_PREFIX}/games`, gamesRouter);

  // Error handler (must be last)
  app.use(errorHandler);

  return app;
}
