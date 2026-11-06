import { createAsyncRouter } from '@/shared/utils/async-handler';
import { validate } from '@/middleware/validate';
import { authenticate } from '@/middleware/auth';
import { authorize } from '@/shared/permissions/authorize';
import { role, ROLES } from '@/shared/permissions';
import { queryGameServerSchema } from './query.validation';
import { queryGameServerHandler, listGameDigTypes } from './query.controller';

export const queryRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));

// List all supported GameDig protocols (for the finder's type picker).
queryRouter.get('/types', authenticate, adminOnly, listGameDigTypes);

// Ad-hoc query of any game server by type + host + optional port.
queryRouter.post('/', authenticate, adminOnly, validate(queryGameServerSchema), queryGameServerHandler);
