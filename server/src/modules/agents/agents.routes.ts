import type { Request, Response, NextFunction } from 'express';
import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import {
  createAgentSchema,
  updateAgentSchema,
  registerAgentSchema,
  listAgentsSchema,
  createAgentLogSchema,
  listAgentLogsSchema,
} from './agents.validation';
import {
  listAgents,
  getAgent,
  createAgent,
  registerAgent,
  updateAgent,
  deleteAgent,
  listAgentLogs,
  createAgentLog,
} from './agents.controller';

export const agentsRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));

// Basic per-address throttle on the public registration endpoint.
const REGISTER_LIMIT = 10;
const REGISTER_WINDOW_MS = 60_000;
const registerAttempts = new Map<string, number[]>();

function rateLimitRegister(req: Request, res: Response, next: NextFunction): void {
  const key = req.socket?.remoteAddress ?? 'unknown';
  const now = Date.now();
  const recent = (registerAttempts.get(key) ?? []).filter((t) => now - t < REGISTER_WINDOW_MS);

  if (recent.length >= REGISTER_LIMIT) {
    res.status(429).json({
      message: 'Too many registration attempts; try again later',
      code: 'TOO_MANY_REQUESTS',
    });
    return;
  }

  recent.push(now);
  registerAttempts.set(key, recent);
  next();
}

// Public self-registration: agents authenticate with a bearer token, not a
// user session.
agentsRouter.post('/register', rateLimitRegister, validate(registerAgentSchema), registerAgent);

agentsRouter.get('/', authenticate, adminOnly, validate(listAgentsSchema, 'query'), listAgents);
agentsRouter.get('/:id/logs', authenticate, adminOnly, validate(listAgentLogsSchema, 'query'), listAgentLogs);
agentsRouter.get('/:id', authenticate, adminOnly, getAgent);
agentsRouter.post('/', authenticate, adminOnly, validate(createAgentSchema), createAgent);
agentsRouter.patch('/:id', authenticate, adminOnly, validate(updateAgentSchema), updateAgent);
agentsRouter.delete('/:id', authenticate, adminOnly, deleteAgent);
agentsRouter.post('/:id/logs', authenticate, adminOnly, validate(createAgentLogSchema), createAgentLog);
