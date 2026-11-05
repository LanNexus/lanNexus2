import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import { addKeySchema, assignKeySchema } from './keys.validation';
import { listKeys, addKey, claimKey, assignKey, unassignKey, deleteKey } from './keys.controller';

export const keysRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));

// List keys — shape depends on role (admin sees all, user sees own)
keysRouter.get('/:gameId/keys', authenticate, listKeys);

// Add a key (admin)
keysRouter.post('/:gameId/keys', authenticate, adminOnly, validate(addKeySchema), addKey);

// Claim an available key (authenticated user)
keysRouter.post('/:gameId/keys/claim', authenticate, claimKey);

// Assign a key to a user (admin)
keysRouter.post('/:gameId/keys/:keyId/assign', authenticate, adminOnly, validate(assignKeySchema), assignKey);

// Unassign a key (admin)
keysRouter.post('/:gameId/keys/:keyId/unassign', authenticate, adminOnly, unassignKey);

// Delete a key (admin)
keysRouter.delete('/:gameId/keys/:keyId', authenticate, adminOnly, deleteKey);
