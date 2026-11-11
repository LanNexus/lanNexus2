import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate, optionalAuthenticate } from '@/middleware/auth';
import { listSessionsQuerySchema, listGameSessionsQuerySchema } from './play-sessions.validation';
import {
  startSession,
  endSession,
  listGameSessions,
  listAllSessions,
  getSessionStats,
} from './play-sessions.controller';

export const playSessionsRouter = createAsyncRouter();

// Game-specific session routes
playSessionsRouter.post('/:gameId/sessions', authenticate, startSession);
playSessionsRouter.patch('/:gameId/sessions/:id', authenticate, endSession);
playSessionsRouter.get('/:gameId/sessions', optionalAuthenticate, validate(listGameSessionsQuerySchema, 'query'), listGameSessions);

// Global session routes
playSessionsRouter.get('/sessions/stats', getSessionStats);
playSessionsRouter.get('/sessions', validate(listSessionsQuerySchema, 'query'), listAllSessions);
