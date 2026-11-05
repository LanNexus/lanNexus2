import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import {
  createAgentSchema,
  updateAgentSchema,
  listAgentsSchema,
  createAgentLogSchema,
  listAgentLogsSchema,
} from './agents.validation';
import {
  listAgents,
  getAgent,
  createAgent,
  updateAgent,
  deleteAgent,
  listAgentLogs,
  createAgentLog,
} from './agents.controller';

export const agentsRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));

agentsRouter.get('/', authenticate, adminOnly, validate(listAgentsSchema, 'query'), listAgents);
agentsRouter.get('/:id/logs', authenticate, adminOnly, validate(listAgentLogsSchema, 'query'), listAgentLogs);
agentsRouter.get('/:id', authenticate, adminOnly, getAgent);
agentsRouter.post('/', authenticate, adminOnly, validate(createAgentSchema), createAgent);
agentsRouter.patch('/:id', authenticate, adminOnly, validate(updateAgentSchema), updateAgent);
agentsRouter.delete('/:id', authenticate, adminOnly, deleteAgent);
agentsRouter.post('/:id/logs', authenticate, adminOnly, validate(createAgentLogSchema), createAgentLog);
