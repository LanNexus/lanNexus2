import { createAsyncRouter } from '../../shared/utils/async-handler';
import { validate } from '../../middleware/validate';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../shared/permissions/authorize';
import { role, ROLES } from '../../shared/permissions';
import { listUsersSchema, createUserSchema, updateUserSchema } from './admin.validation';
import { listUsers, getUser, createUser, updateUser, deleteUser } from './admin.controller';

export const adminRouter = createAsyncRouter();

const adminOnly = authorize(role(ROLES.ADMIN));

adminRouter.get('/users', authenticate, adminOnly, validate(listUsersSchema, 'query'), listUsers);
adminRouter.get('/users/:id', authenticate, adminOnly, getUser);
adminRouter.post('/users', authenticate, adminOnly, validate(createUserSchema), createUser);
adminRouter.patch('/users/:id', authenticate, adminOnly, validate(updateUserSchema), updateUser);
adminRouter.delete('/users/:id', authenticate, adminOnly, deleteUser);
